/**
 * @lobsterai/dsh-bundle — Pre-mutation file snapshot capture.
 *
 * Right before an approved `write` / `edit` / `apply_patch` / Office edit tool
 * body runs (`tools/execute`), asks Electron main to record the pre-call state
 * of the target files. Main owns the snapshot store; `lobster_rewind_files`
 * reads and restores it.
 *
 * Fail-soft and bounded: a timeout, bridge absence, or error never blocks the
 * tool call and never changes its result.
 */

import { extractMutationTargetPaths, WITNESSED_MUTATION_TOOLS } from './delivery-witness-helpers.mjs';
import {
  callLobsterBridge,
  getHostState,
  resolveSessionContext,
  resolveSessionId,
  resolveSessionWorkspaceDir,
} from './shared-state.mjs';

const FILE_SNAPSHOT_BRIDGE_PATH = '/dsh-bridge/file-snapshot';
const SNAPSHOT_TIMEOUT_MS = 5_000;
const MAX_SNAPSHOT_TARGETS = 20;

export const name = 'lobster-file-snapshots';
export const inject = ['tools'];

export function apply(ctx) {
  const state = getHostState(ctx);

  ctx.on('tools/execute', async (exec, next) => {
    try {
      if (exec && exec.host === undefined && WITNESSED_MUTATION_TOOLS.has(exec.name)
        && state.bridgeUrl && !exec.signal?.aborted) {
        const sessionId = resolveSessionId(exec);
        const bound = sessionId ? resolveSessionContext(ctx, state, sessionId) : undefined;
        const workdir = resolveSessionWorkspaceDir(ctx, state, sessionId, bound, exec.agent);
        if (workdir) {
          const targets = extractMutationTargetPaths(exec.name, exec.arguments, workdir)
            .slice(0, MAX_SNAPSHOT_TARGETS);
          if (targets.length > 0) {
            const timeout = AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS);
            const signal = exec.signal ? AbortSignal.any([exec.signal, timeout]) : timeout;
            await callLobsterBridge(state, FILE_SNAPSHOT_BRIDGE_PATH, {
              ...(sessionId ? { sessionId } : {}),
              ...(bound?.coworkSessionId ? { coworkSessionId: bound.coworkSessionId } : {}),
              ...(exec.callId ? { callId: exec.callId } : {}),
              toolName: exec.name,
              workdir,
              paths: targets,
            }, signal);
          }
        }
      }
    } catch {
      // Snapshots must never interfere with tool execution or approval.
    }
    return next();
  });
}
