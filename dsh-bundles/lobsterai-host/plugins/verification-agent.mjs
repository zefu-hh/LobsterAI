/**
 * @lobsterai/dsh-bundle — Built-in read-only verification subagent.
 *
 * Registers `lobster_verify`, which starts an isolated child agent through
 * DSH's `spawn` subagent provider, waits for its report (caller delivery),
 * and returns a PASS / NEEDS_FIX verdict to the calling model. A monotonic
 * tool guard keeps the verification child read-only, and its synthetic session
 * context supplies a dedicated verifier persona without touching LuxAI's
 * configured specialist agents or their workspaces.
 */

import { randomUUID } from 'node:crypto';

import { defineTool } from '@deepseek-ai/dsh-tools';

import { DELEGATE_MAX_DEPTH } from './agent-delegation-helpers.mjs';
import { getHostState, resolveSessionContext, resolveSessionId, resolveSessionWorkspaceDir } from './shared-state.mjs';
import {
  VERIFICATION_CHILD_LABEL,
  VERIFICATION_GUIDANCE_TEXT,
  VERIFICATION_LIMITS,
  VERIFICATION_TIMEOUT_SECONDS,
  VERIFICATION_TOOL_DESCRIPTION,
  VERIFICATION_TOOL_NAME,
  buildVerificationChildContext,
  buildVerificationPrompt,
  formatVerificationText,
  isVerificationToolAllowed,
  normalizeVerificationArgs,
  parseVerificationReport,
} from './verification-agent-helpers.mjs';

export const name = 'lobster-verification-agent';
export const inject = ['tools', 'subagents', 'systemPrompt'];

const LOG_TAG = '[lobster-verification]';

/**
 * @param {any} ctx
 */
export function apply(ctx) {
  const state = getHostState(ctx);
  /** Child session ids currently running as the built-in read-only verifier. */
  const verificationSessionIds = new Set();

  const disposeGuard = ctx.tools.guard((exec) => {
    const sid = resolveSessionId(exec);
    if (!sid || !verificationSessionIds.has(sid)) return undefined;
    const toolName = typeof exec?.name === 'string' ? exec.name : '';
    if (isVerificationToolAllowed(toolName)) return undefined;
    return {
      reason: `The verification subagent is read-only: "${toolName || 'unknown'}" is unavailable. Inspect the workspace with read-only tools and report findings instead.`,
    };
  });

  const tool = defineTool({
    name: VERIFICATION_TOOL_NAME,
    description: VERIFICATION_TOOL_DESCRIPTION,
    parameters: {
      task: {
        type: 'string',
        required: true,
        description: 'Short summary of what the user asked and what should now be true (the verifier does not see this conversation).',
      },
      files: {
        type: 'array',
        description: 'Absolute paths (or workspace-relative paths) of files created or changed by the work.',
        items: { type: 'string' },
      },
      criteria: {
        type: 'array',
        description: 'Acceptance criteria or specific claims the verifier should check.',
        items: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          verdict: { type: 'string', required: true },
          report: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatVerificationText(value) }],
    },
    async execute(args, exec) {
      const normalized = normalizeVerificationArgs(args);
      if (!normalized.ok) throw new Error(normalized.error);
      const parent = exec.agent;
      if (!parent) throw new Error(`${VERIFICATION_TOOL_NAME} requires a calling agent.`);
      if (!exec.signal?.aborted && !ctx.subagents?.getProvider?.('spawn')) {
        throw new Error('Subagent support is unavailable in this environment; verify the work directly instead.');
      }

      const parentSessionId = resolveSessionId(exec);
      if (parentSessionId && verificationSessionIds.has(parentSessionId)) {
        throw new Error('The verification subagent cannot start another verification.');
      }
      const parentBound = parentSessionId ? resolveSessionContext(ctx, state, parentSessionId) : undefined;
      const cwd = resolveSessionWorkspaceDir(ctx, state, parentSessionId, parentBound, parent);
      if (!cwd) throw new Error('No session working directory is available for verification.');

      const childId = randomUUID();
      const controller = new AbortController();
      const onParentAbort = () => controller.abort(exec.signal?.reason);
      if (exec.signal?.aborted) controller.abort(exec.signal.reason);
      else exec.signal?.addEventListener?.('abort', onParentAbort, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error('verification timed out'));
      }, VERIFICATION_TIMEOUT_SECONDS * 1000);
      timer.unref?.();

      try {
        // Bind the synthetic read-only context before the child's first prompt assembly.
        state.sessionContexts.set(childId, buildVerificationChildContext({ cwd }));
        verificationSessionIds.add(childId);
        const started = await ctx.subagents.startActivation({
          provider: 'spawn',
          childId,
          parent,
          label: VERIFICATION_CHILD_LABEL,
          prompt: [{ type: 'text', text: buildVerificationPrompt(normalized.value, { cwd }) }],
          cwd,
          maxDepth: DELEGATE_MAX_DEPTH,
          signal: controller.signal,
          delivery: 'caller',
        });
        const result = await started.result;
        const parsed = parseVerificationReport(result?.output);
        const stopReason = typeof result?.stopReason === 'string' ? result.stopReason : 'unknown';
        let verdict = parsed.verdict;
        let report = parsed.report;
        if (stopReason !== 'completed') {
          verdict = 'unknown';
          const diagnostic = typeof result?.diagnostic === 'string' ? result.diagnostic.trim() : '';
          report = [diagnostic, report].filter(Boolean).join('\n\n') || `Verification ended early (${stopReason}).`;
        } else if (!parsed.hasMarker && !report) {
          report = 'The verifier finished without a report or VERDICT marker.';
        }
        if (verdict === 'unknown') {
          console.log(`${LOG_TAG} verification of "${parentSessionId || 'unknown'}" returned no trustworthy verdict (stop=${stopReason})`);
        }
        return {
          verdict,
          report: report.slice(0, VERIFICATION_LIMITS.reportChars),
        };
      } catch (error) {
        if (timedOut) {
          return {
            verdict: 'unknown',
            report: `Verification timed out after ${VERIFICATION_TIMEOUT_SECONDS}s. Continue carefully or check the work manually.`,
          };
        }
        throw error;
      } finally {
        clearTimeout(timer);
        exec.signal?.removeEventListener?.('abort', onParentAbort);
        verificationSessionIds.delete(childId);
        state.sessionContexts.delete(childId);
      }
    },
  });

  const disposeTool = ctx.tools.register(tool);
  const disposeSection = ctx.systemPrompt.section({
    name: 'lobsterai:verification-guidance',
    order: ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT') + 10,
    text: (assemblyCtx) => {
      const agent = assemblyCtx?.agent;
      if (!agent) return '';
      if (ctx.tools.get(VERIFICATION_TOOL_NAME, assemblyCtx.scope) !== tool) return '';
      const sessionId = resolveSessionId(agent);
      if (sessionId && verificationSessionIds.has(sessionId)) return '';
      const bound = resolveSessionContext(ctx, state, sessionId);
      if (bound?.sideChat === true) return '';
      return VERIFICATION_GUIDANCE_TEXT;
    },
  });

  ctx.effect(() => () => {
    disposeGuard();
    disposeTool();
    disposeSection();
  }, 'lobster-verification-agent cleanup');
}
