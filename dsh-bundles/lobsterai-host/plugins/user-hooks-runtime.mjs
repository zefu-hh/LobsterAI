/**
 * @lobsterai/dsh-bundle — User-defined tool lifecycle hooks runtime.
 *
 * Watches the two filesystem-scoped hook configs (global `<userData>/hooks.json`
 * and project `<session cwd>/.dsh/hooks.json`) and installs DSH tool pipeline
 * listeners:
 * - `tools/pre-execute` (prepended, runs before built-in approval): a matching
 *   hook can deny the call with a model-facing reason.
 * - `tools/post-execute` (wrapped around the downstream decision): a matching
 *   hook can turn the result into a correctable error or append context.
 *
 * Fail-open by design: hook timeouts, spawn errors, and malformed output never
 * change the tool outcome. Nothing here can approve a tool on the user's behalf.
 */

import fs from 'node:fs';
import path from 'node:path';

import { getHostState, resolveSessionContext, resolveSessionId, resolveSessionWorkspaceDir } from './shared-state.mjs';
import {
  USER_HOOK_EVENT,
  USER_HOOK_LIMITS,
  buildHookPayload,
  interpretUserHookOutcome,
  normalizeUserHooksConfig,
  runCommandHook,
  selectUserHooks,
  summarizeToolResponse,
} from './user-hooks-helpers.mjs';

const LOG_TAG = '[lobster-user-hooks]';
const GLOBAL_CONFIG_FILE = 'hooks.json';
const PROJECT_CONFIG_DIR = '.dsh';
const PROJECT_CONFIG_FILE = 'hooks.json';
const MISS_TTL_MS = 5_000;
const HOOK_MESSAGE_SOURCE_KIND = 'lobster-user-hook';

let createUserMessageModule;

async function defaultCreateUserMessage(input) {
  createUserMessageModule ??= import('@deepseek-ai/dsh-llm');
  const mod = await createUserMessageModule;
  return mod.createUserMessage(input);
}

/**
 * Read and normalize a hooks.json file with mtime/size caching.
 * Missing files are cached as misses for `missTtlMs` to keep tool-call hot paths cheap.
 *
 * @param {{ logger?: { warn?: (message: string) => void }, now?: () => number, missTtlMs?: number }} [options]
 */
export function createHooksConfigReader(options = {}) {
  const { logger, now = Date.now, missTtlMs = MISS_TTL_MS } = options;
  /** @type {Map<string, Record<string, any>>} */
  const entries = new Map();

  function warn(message) {
    try {
      logger?.warn?.(`${LOG_TAG} ${message}`);
    } catch {
      // Logging must never break hook evaluation.
    }
  }

  /**
   * @param {string} filePath
   * @returns {{ PreToolUse: Array<Record<string, unknown>>, PostToolUse: Array<Record<string, unknown>> } | null}
   */
  function read(filePath) {
    const cached = entries.get(filePath);
    if (cached?.kind === 'miss' && now() - cached.at < missTtlMs) return null;
    if (cached?.kind === 'invalid') {
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) return null;
        if (stat.mtimeMs === cached.mtimeMs && stat.size === cached.size) return null;
      } catch {
        return null;
      }
    }

    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        entries.set(filePath, { kind: 'miss', at: now() });
      } else {
        warn(`cannot inspect ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
      }
      return null;
    }
    if (!stat.isFile()) return null;

    const hit = entries.get(filePath);
    if (hit?.kind === 'file' && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      return hit.config;
    }

    let text;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      warn(`cannot read ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }

    let raw;
    try {
      raw = text.trim().length > 0 ? JSON.parse(text) : {};
    } catch (error) {
      warn(`ignoring ${filePath}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
      entries.set(filePath, { kind: 'invalid', mtimeMs: stat.mtimeMs, size: stat.size });
      return null;
    }

    const { config, warnings } = normalizeUserHooksConfig(raw);
    for (const warning of warnings) warn(`${filePath}: ${warning}`);
    entries.set(filePath, { kind: 'file', mtimeMs: stat.mtimeMs, size: stat.size, config });
    return config;
  }

  return { read };
}

function hookEnvironment(eventName, target, toolName) {
  return {
    LOBSTERAI_HOOK_EVENT: eventName,
    ...(target.sessionId ? { LOBSTERAI_HOOK_SESSION_ID: target.sessionId } : {}),
    ...(target.agentId ? { LOBSTERAI_HOOK_AGENT_ID: target.agentId } : {}),
    ...(target.cwd ? { LOBSTERAI_HOOK_CWD: target.cwd } : {}),
    LOBSTERAI_HOOK_TOOL_NAME: toolName,
  };
}

function contextSummary(toolName, count) {
  const base = `User hook context after ${toolName}`;
  const suffix = count > 1 ? ` (${count} hooks)` : '';
  return `${base}${suffix}`.slice(0, USER_HOOK_LIMITS.summaryChars);
}

async function buildContextMessages(createUserMessage, parts, toolName) {
  const text = parts.join('\n\n').slice(0, USER_HOOK_LIMITS.contextChars);
  if (!text) return [];
  const notice = await createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: HOOK_MESSAGE_SOURCE_KIND,
      form: 'notice',
      summary: contextSummary(toolName, parts.length),
    },
  });
  return [notice];
}

/**
 * Install the user hook listeners on a Cordis context.
 *
 * @param {any} ctx
 * @param {{
 *   logger?: { warn?: (message: string) => void },
 *   configReader?: { read: (filePath: string) => any },
 *   runCommandHook?: typeof runCommandHook,
 *   createUserMessage?: (input: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>,
 * }} [deps]
 */
export function applyUserHooks(ctx, deps = {}) {
  const state = getHostState(ctx);
  const logger = deps.logger ?? ctx.logger;
  const configReader = deps.configReader ?? createHooksConfigReader({ logger });
  const runHookCommand = deps.runCommandHook ?? runCommandHook;
  const createUserMessage = deps.createUserMessage ?? defaultCreateUserMessage;

  function warn(message) {
    try {
      logger?.warn?.(`${LOG_TAG} ${message}`);
    } catch {
      // Logging must never affect tool execution.
    }
  }

  function resolveTarget(exec) {
    const sessionId = resolveSessionId(exec);
    const bound = sessionId ? resolveSessionContext(ctx, state, sessionId) : undefined;
    const cwd = resolveSessionWorkspaceDir(ctx, state, sessionId, bound, exec?.agent);
    return {
      sessionId,
      cwd,
      agentId: typeof bound?.agentId === 'string' && bound.agentId.length > 0 ? bound.agentId : 'main',
    };
  }

  function configFilePaths(target) {
    const paths = [];
    if (typeof state.workspacesDir === 'string' && state.workspacesDir.length > 0) {
      paths.push(path.join(path.dirname(state.workspacesDir), GLOBAL_CONFIG_FILE));
    }
    if (typeof target.cwd === 'string' && target.cwd.length > 0) {
      paths.push(path.join(target.cwd, PROJECT_CONFIG_DIR, PROJECT_CONFIG_FILE));
    }
    return paths;
  }

  function hooksFor(eventName, toolName, target) {
    const hooks = [];
    for (const filePath of configFilePaths(target)) {
      const config = configReader.read(filePath);
      if (!config) continue;
      hooks.push(...selectUserHooks(config, eventName, toolName));
    }
    return hooks;
  }

  function runOne(eventName, hook, payload, target, exec) {
    return runHookCommand({
      command: hook.command,
      timeoutSeconds: hook.timeoutSeconds,
      cwd: target.cwd,
      env: hookEnvironment(eventName, target, exec.name),
      payload,
      signal: exec.signal,
    });
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      if (!exec || exec.host !== undefined || exec.signal?.aborted) return await next();
      const toolName = typeof exec.name === 'string' ? exec.name : '';
      if (!toolName) return await next();
      const target = resolveTarget(exec);
      const hooks = hooksFor(USER_HOOK_EVENT.PreToolUse, toolName, target);
      if (hooks.length === 0) return await next();
      const payload = buildHookPayload({
        event: USER_HOOK_EVENT.PreToolUse,
        sessionId: target.sessionId,
        agentId: target.agentId,
        cwd: target.cwd,
        toolName,
        toolInput: exec.arguments,
        callId: typeof exec.callId === 'string' ? exec.callId : undefined,
      });
      for (const hook of hooks) {
        if (exec.signal?.aborted) return await next();
        const outcome = await runOne(USER_HOOK_EVENT.PreToolUse, hook, payload, target, exec);
        const interpreted = interpretUserHookOutcome(USER_HOOK_EVENT.PreToolUse, outcome);
        if (interpreted.warning) warn(`PreToolUse "${toolName}": ${interpreted.warning}`);
        if (interpreted.action === 'deny') {
          return { kind: 'deny', reason: interpreted.reason || 'Blocked by a user PreToolUse hook.' };
        }
      }
    } catch (error) {
      warn(`PreToolUse hook error: ${error instanceof Error ? error.message : String(error)}`);
    }
    return await next();
  }, { prepend: true });

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    try {
      if (!exec || exec.host !== undefined || exec.signal?.aborted) return decision;
      const toolName = typeof exec.name === 'string' ? exec.name : '';
      if (!toolName) return decision;
      const target = resolveTarget(exec);
      const hooks = hooksFor(USER_HOOK_EVENT.PostToolUse, toolName, target);
      if (hooks.length === 0) return decision;
      const payload = buildHookPayload({
        event: USER_HOOK_EVENT.PostToolUse,
        sessionId: target.sessionId,
        agentId: target.agentId,
        cwd: target.cwd,
        toolName,
        toolInput: exec.arguments,
        callId: typeof exec.callId === 'string' ? exec.callId : undefined,
        toolResponse: summarizeToolResponse(result),
      });
      const contexts = [];
      for (const hook of hooks) {
        if (exec.signal?.aborted) break;
        const outcome = await runOne(USER_HOOK_EVENT.PostToolUse, hook, payload, target, exec);
        const interpreted = interpretUserHookOutcome(USER_HOOK_EVENT.PostToolUse, outcome);
        if (interpreted.warning) warn(`PostToolUse "${toolName}": ${interpreted.warning}`);
        if (interpreted.action === 'block') {
          return {
            kind: 'block',
            feedback: [{ type: 'text', text: interpreted.reason || 'Tool result blocked by a user PostToolUse hook.' }],
            ...(contexts.length > 0
              ? { additionalContexts: await buildContextMessages(createUserMessage, contexts, toolName) }
              : {}),
          };
        }
        if (interpreted.action === 'context' && interpreted.context) {
          contexts.push(interpreted.context);
        }
      }
      if (contexts.length === 0) return decision;
      const messages = await buildContextMessages(createUserMessage, contexts, toolName);
      return {
        ...decision,
        additionalContexts: [...messages, ...(Array.isArray(decision?.additionalContexts) ? decision.additionalContexts : [])],
      };
    } catch (error) {
      warn(`PostToolUse hook error: ${error instanceof Error ? error.message : String(error)}`);
    }
    return decision;
  });

  state.pluginsReady.userHooks = true;
  const dispose = ctx.effect?.(() => () => {
    state.pluginsReady.userHooks = false;
  }, 'lobster-user-hooks cleanup');
  return dispose;
}
