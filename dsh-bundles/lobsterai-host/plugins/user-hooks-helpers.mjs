/**
 * @lobsterai/dsh-bundle — User-defined tool lifecycle hook helpers.
 *
 * Pure functions behind `user-hooks.mjs`:
 * - normalize a `hooks.json` document into matcher groups and command hooks
 * - select the hooks that apply to one event/tool
 * - build the JSON payload delivered on stdin and interpret a hook's output
 * - run one command hook through the platform shell with timeout/cancellation
 *
 * No `@deepseek-ai/*` imports here so desktop tests can import this module
 * without the bundled DSH runtime.
 */

import { spawn } from 'node:child_process';

export const USER_HOOK_CONFIG_VERSION = 1;

export const USER_HOOK_EVENT = Object.freeze({
  PreToolUse: 'PreToolUse',
  PostToolUse: 'PostToolUse',
});

const EVENT_NAMES = new Set(Object.values(USER_HOOK_EVENT));

export const USER_HOOK_LIMITS = Object.freeze({
  matcherGroupsPerEvent: 32,
  hooksPerMatcher: 8,
  commandChars: 4096,
  defaultTimeoutSeconds: 30,
  maxTimeoutSeconds: 120,
  outputChars: 64 * 1024,
  responseChars: 16 * 1024,
  contextChars: 16 * 1024,
  summaryChars: 100,
});

const DEFAULT_DENY_REASON = 'Blocked by a user PreToolUse hook.';
const DEFAULT_BLOCK_REASON = 'Tool result blocked by a user PostToolUse hook.';

function trimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function clampTimeoutSeconds(value) {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
  if (!Number.isFinite(numeric) || numeric <= 0) return USER_HOOK_LIMITS.defaultTimeoutSeconds;
  return Math.min(USER_HOOK_LIMITS.maxTimeoutSeconds, Math.max(1, Math.round(numeric)));
}

/**
 * Normalize one parsed hooks.json document.
 *
 * @param {unknown} raw - parsed JSON value.
 * @returns {{ config: { PreToolUse: Array<Record<string, unknown>>, PostToolUse: Array<Record<string, unknown>> }, warnings: string[] }}
 */
export function normalizeUserHooksConfig(raw) {
  /** @type {{ PreToolUse: Array<Record<string, unknown>>, PostToolUse: Array<Record<string, unknown>> }} */
  const config = { [USER_HOOK_EVENT.PreToolUse]: [], [USER_HOOK_EVENT.PostToolUse]: [] };
  const warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push('hooks config must be a JSON object');
    return { config, warnings };
  }
  const record = /** @type {Record<string, unknown>} */ (raw);
  if (record.version !== undefined && record.version !== USER_HOOK_CONFIG_VERSION) {
    warnings.push(`unsupported hooks config version ${JSON.stringify(record.version)}; reading it as version ${USER_HOOK_CONFIG_VERSION}`);
  }
  const hooks = record.hooks;
  if (hooks === undefined) return { config, warnings };
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) {
    warnings.push('"hooks" must be an object keyed by event name');
    return { config, warnings };
  }
  for (const [eventName, groups] of Object.entries(/** @type {Record<string, unknown>} */ (hooks))) {
    if (!EVENT_NAMES.has(eventName)) {
      warnings.push(`unknown hook event "${eventName}" ignored`);
      continue;
    }
    if (!Array.isArray(groups)) {
      warnings.push(`hooks.${eventName} must be an array`);
      continue;
    }
    if (groups.length > USER_HOOK_LIMITS.matcherGroupsPerEvent) {
      warnings.push(`hooks.${eventName} has ${groups.length} matcher groups; only the first ${USER_HOOK_LIMITS.matcherGroupsPerEvent} are used`);
    }
    for (const group of groups.slice(0, USER_HOOK_LIMITS.matcherGroupsPerEvent)) {
      if (!group || typeof group !== 'object' || Array.isArray(group)) {
        warnings.push(`hooks.${eventName}: matcher group must be an object`);
        continue;
      }
      const groupRecord = /** @type {Record<string, unknown>} */ (group);
      const matcher = typeof groupRecord.matcher === 'string' ? groupRecord.matcher.trim() : '';
      const matchesAll = matcher === '' || matcher === '*';
      let regex = null;
      if (!matchesAll) {
        try {
          regex = new RegExp(matcher);
        } catch (error) {
          warnings.push(`hooks.${eventName}: invalid matcher "${matcher}" (${error instanceof Error ? error.message : String(error)}) ignored`);
          continue;
        }
      }
      const entries = Array.isArray(groupRecord.hooks) ? groupRecord.hooks : [];
      if (!Array.isArray(groupRecord.hooks)) {
        warnings.push(`hooks.${eventName}: matcher "${matcher || '*'}" has no hooks array`);
      }
      if (entries.length > USER_HOOK_LIMITS.hooksPerMatcher) {
        warnings.push(`hooks.${eventName}: matcher "${matcher || '*'}" has ${entries.length} hooks; only the first ${USER_HOOK_LIMITS.hooksPerMatcher} are used`);
      }
      const commands = [];
      for (const entry of entries.slice(0, USER_HOOK_LIMITS.hooksPerMatcher)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          warnings.push(`hooks.${eventName}: matcher "${matcher || '*'}" has a non-object hook entry`);
          continue;
        }
        const entryRecord = /** @type {Record<string, unknown>} */ (entry);
        if (entryRecord.type !== undefined && entryRecord.type !== 'command') {
          warnings.push(`hooks.${eventName}: unsupported hook type ${JSON.stringify(entryRecord.type)}; only "command" is supported`);
          continue;
        }
        const command = trimmedString(entryRecord.command);
        if (!command) {
          warnings.push(`hooks.${eventName}: matcher "${matcher || '*'}" has a hook without a command`);
          continue;
        }
        if (command.length > USER_HOOK_LIMITS.commandChars) {
          warnings.push(`hooks.${eventName}: command longer than ${USER_HOOK_LIMITS.commandChars} characters ignored`);
          continue;
        }
        commands.push({
          command,
          timeoutSeconds: clampTimeoutSeconds(entryRecord.timeout),
        });
      }
      if (commands.length > 0) {
        config[eventName].push({ matcher, matchesAll, regex, commands });
      }
    }
  }
  return { config, warnings };
}

/**
 * Pick the command hooks that match one event and tool name.
 *
 * @param {{ PreToolUse?: Array<Record<string, unknown>>, PostToolUse?: Array<Record<string, unknown>> } | null | undefined} config
 * @param {string} eventName
 * @param {string} toolName
 * @returns {Array<{ command: string, timeoutSeconds: number }>}
 */
export function selectUserHooks(config, eventName, toolName) {
  const groups = config?.[eventName];
  if (!Array.isArray(groups) || typeof toolName !== 'string' || toolName.length === 0) return [];
  const selected = [];
  for (const group of groups) {
    const matches = group?.matchesAll === true
      || (group?.regex instanceof RegExp && group.regex.test(toolName));
    if (!matches) continue;
    for (const hook of Array.isArray(group?.commands) ? group.commands : []) selected.push(hook);
  }
  return selected;
}

/**
 * Build the JSON payload written to a hook command's stdin.
 *
 * @param {{
 *   event: string,
 *   sessionId?: string,
 *   agentId?: string,
 *   cwd?: string,
 *   toolName: string,
 *   toolInput?: unknown,
 *   callId?: string,
 *   toolResponse?: unknown,
 * }} input
 * @returns {Record<string, unknown>}
 */
export function buildHookPayload(input) {
  return {
    hook_event_name: input.event,
    ...(input.sessionId ? { session_id: input.sessionId } : {}),
    ...(input.agentId ? { agent_id: input.agentId } : {}),
    ...(input.cwd ? { cwd: input.cwd } : {}),
    tool_name: input.toolName,
    ...(input.callId ? { tool_use_id: input.callId, call_id: input.callId } : {}),
    tool_input: input.toolInput === undefined ? {} : input.toolInput,
    ...(input.toolResponse !== undefined ? { tool_response: input.toolResponse } : {}),
  };
}

/**
 * Summarize a DSH tool result into JSON-safe hook payload data.
 *
 * @param {{ content?: unknown, isError?: unknown } | null | undefined} result
 * @param {number} [maxChars]
 * @returns {{ is_error: boolean, content: string }}
 */
export function summarizeToolResponse(result, maxChars = USER_HOOK_LIMITS.responseChars) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  const limit = Math.max(0, maxChars);
  const parts = [];
  let written = 0;
  let truncated = false;
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    const text = block.type === 'text' && typeof block.text === 'string'
      ? block.text
      : (typeof block.type === 'string' ? `[${block.type}]` : '');
    if (!text) continue;
    const separator = written > 0 ? 1 : 0;
    const room = limit - written - separator;
    if (room <= 0) {
      truncated = true;
      break;
    }
    if (separator) parts.push('\n');
    parts.push(text.slice(0, room));
    written += separator + Math.min(text.length, room);
    if (text.length > room) {
      truncated = true;
      break;
    }
  }
  return {
    is_error: result?.isError === true,
    content: truncated ? `${parts.join('')}\n…[truncated]` : parts.join(''),
  };
}

function parseJsonObject(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const value = JSON.parse(trimmed);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function decisionFromDocument(eventName, doc) {
  const specific = doc.hookSpecificOutput && typeof doc.hookSpecificOutput === 'object' && !Array.isArray(doc.hookSpecificOutput)
    ? doc.hookSpecificOutput
    : undefined;
  const reason = trimmedString(specific?.permissionDecisionReason)
    || trimmedString(doc.reason)
    || trimmedString(specific?.reason)
    || trimmedString(doc.systemMessage);

  if (eventName === USER_HOOK_EVENT.PreToolUse) {
    const permission = trimmedString(specific?.permissionDecision).toLowerCase()
      || trimmedString(doc.permissionDecision).toLowerCase();
    const decision = trimmedString(doc.decision).toLowerCase()
      || trimmedString(specific?.decision).toLowerCase();
    if (permission === 'deny' || permission === 'block') {
      return { action: 'deny', reason: reason || DEFAULT_DENY_REASON };
    }
    if (decision === 'block' || decision === 'deny') {
      return { action: 'deny', reason: reason || DEFAULT_DENY_REASON };
    }
    return null;
  }

  const blockDecision = trimmedString(doc.decision).toLowerCase()
    || trimmedString(specific?.decision).toLowerCase();
  if (blockDecision === 'block') {
    return { action: 'block', reason: reason || DEFAULT_BLOCK_REASON };
  }
  const context = trimmedString(specific?.additionalContext) || trimmedString(doc.additionalContext);
  if (context) {
    return { action: 'context', context: context.slice(0, USER_HOOK_LIMITS.contextChars) };
  }
  return null;
}

/**
 * Interpret one finished hook command into a harness decision.
 * Non-decision failures are reported as `warning` and otherwise ignored (fail-open).
 *
 * @param {string} eventName
 * @param {{ exitCode?: number | null, stdout?: string, stderr?: string, timedOut?: boolean, aborted?: boolean, spawnError?: string | null }} outcome
 * @returns {{ action: 'ignore' | 'deny' | 'block' | 'context', reason?: string, context?: string, warning?: string }}
 */
export function interpretUserHookOutcome(eventName, outcome) {
  if (outcome?.aborted) return { action: 'ignore' };
  if (outcome?.spawnError) return { action: 'ignore', warning: `hook could not start: ${outcome.spawnError}` };
  if (outcome?.timedOut) return { action: 'ignore', warning: 'hook timed out and was ignored' };
  const stdout = typeof outcome?.stdout === 'string' ? outcome.stdout : '';
  const stderr = typeof outcome?.stderr === 'string' ? outcome.stderr : '';
  const exitCode = outcome?.exitCode ?? null;
  if (exitCode === 2) {
    const reason = trimmedString(stderr) || trimmedString(stdout);
    return eventName === USER_HOOK_EVENT.PreToolUse
      ? { action: 'deny', reason: reason || DEFAULT_DENY_REASON }
      : { action: 'block', reason: reason || DEFAULT_BLOCK_REASON };
  }
  if (exitCode !== 0) {
    return { action: 'ignore', warning: `hook exited with code ${exitCode === null ? 'null' : exitCode}` };
  }
  const doc = parseJsonObject(stdout);
  if (!doc) return { action: 'ignore' };
  return decisionFromDocument(eventName, doc) ?? { action: 'ignore' };
}

function killChildTree(child, spawnImpl) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && typeof child.pid === 'number') {
    // Kill the whole tree while the shell is still its root; killing the shell
    // first would orphan the hook process and keep stdout pipes open.
    try {
      const killer = spawnImpl('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer?.unref?.();
      killer?.on?.('error', () => {});
    } catch {
      // Fall through to the direct signal below.
    }
  }
  try {
    child.kill();
  } catch {
    // The process may have exited between the check and the signal.
  }
}

/**
 * Run one command hook through the platform shell and settle with its output.
 *
 * @param {{
 *   command: string,
 *   timeoutSeconds?: number,
 *   cwd?: string,
 *   env?: Record<string, string>,
 *   payload: unknown,
 *   signal?: AbortSignal,
 *   spawnImpl?: typeof spawn,
 *   maxOutputChars?: number,
 * }} options
 * @returns {Promise<{ exitCode: number | null, stdout: string, stderr: string, timedOut: boolean, aborted: boolean, spawnError: string | null }>}
 */
export function runCommandHook(options) {
  const {
    command,
    timeoutSeconds = USER_HOOK_LIMITS.defaultTimeoutSeconds,
    cwd,
    env,
    payload,
    signal,
    spawnImpl = spawn,
    maxOutputChars = USER_HOOK_LIMITS.outputChars,
  } = options;
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    let child;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => {
      aborted = true;
      killChildTree(child, spawnImpl);
      finish({ exitCode: null, stdout, stderr, timedOut, aborted: true, spawnError: null });
    };

    if (signal?.aborted) {
      resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false, aborted: true, spawnError: null });
      return;
    }

    try {
      child = spawnImpl(command, {
        shell: true,
        cwd,
        env: { ...process.env, ...env },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        spawnError: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const appendOutput = (current, chunk) => {
      if (current.length >= maxOutputChars) return current;
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      return current + text.slice(0, maxOutputChars - current.length);
    };
    child.stdout?.on('data', (chunk) => { stdout = appendOutput(stdout, chunk); });
    child.stderr?.on('data', (chunk) => { stderr = appendOutput(stderr, chunk); });
    child.stdin?.on('error', () => { /* The hook may exit without reading stdin. */ });
    child.on('error', (error) => {
      finish({
        exitCode: null,
        stdout,
        stderr,
        timedOut,
        aborted,
        spawnError: error instanceof Error ? error.message : String(error),
      });
    });
    child.on('close', (code) => {
      finish({ exitCode: code, stdout, stderr, timedOut, aborted, spawnError: null });
    });

    const timeoutMs = clampTimeoutSeconds(timeoutSeconds) * 1000;
    timer = setTimeout(() => {
      timedOut = true;
      killChildTree(child, spawnImpl);
      // Settle now: a surviving grandchild can hold the stdio pipes open and
      // delay `close` indefinitely on Windows.
      finish({ exitCode: null, stdout, stderr, timedOut: true, aborted: false, spawnError: null });
    }, timeoutMs);

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      child.stdin?.end(JSON.stringify(payload ?? {}));
    } catch {
      // Ignore a closed stdin; the close/error handler settles the result.
    }
  });
}
