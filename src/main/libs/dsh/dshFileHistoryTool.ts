// File snapshot capture bridge handler and the `lobster_rewind_files` host tool.
// Snapshots are recorded before write/edit mutations and restored through the
// main-owned FileSnapshotService; models reach them only through this approval-
// gated host tool.

import { DSH_REWIND_FILES_TOOL } from '../../../shared/dshEngine/hostConstants';
import {
  type FileRewindResult,
  type FileSnapshotService,
  type FileSnapshotSummary,
  resolveFileSnapshotKey,
} from '../fileSnapshots/fileSnapshotService';
import type { HostToolProvider } from './dshHostBridgeWiring';
import type { DshBridgeFileSnapshotRequest, DshHostToolDescriptor } from './dshHostManager';

export const REWIND_FILES_TOOL_DESCRIPTOR: DshHostToolDescriptor = {
  name: DSH_REWIND_FILES_TOOL,
  description: [
    'List or restore LuxAI file snapshots for this session.',
    'LuxAI records a snapshot before every write/edit tool call. `action: "list"` shows recent snapshots (newest first) with their snapshot ids and files.',
    '`action: "rewind"` with a `snapshot_id` restores or deletes every file touched at or after that snapshot so the workspace returns to the state before that tool call.',
    'Use only when the user explicitly asks to undo file changes; rewinding overwrites newer edits and cannot be undone.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['list', 'rewind'],
        description: 'list: show recent file snapshots. rewind: restore files to the state before the given snapshot.',
      },
      snapshot_id: {
        type: 'string',
        description: 'Snapshot id from action "list"; required for action "rewind".',
      },
    },
    required: ['action'],
  },
  isConcurrencySafe: false,
};

export interface FileHistoryToolOptions {
  service: FileSnapshotService;
}

function formatTime(createdAt: number): string {
  try {
    return new Date(createdAt).toISOString();
  } catch {
    return String(createdAt);
  }
}

function formatSnapshotFiles(snapshot: FileSnapshotSummary): string[] {
  return snapshot.files.map((file) => {
    if (file.skipped) return `  - ${file.path} [skipped: ${file.skipped}]`;
    return `  - ${file.path} (${file.existed ? 'existing file' : 'did not exist yet'})`;
  });
}

export function formatSnapshotListText(snapshots: readonly FileSnapshotSummary[]): string {
  if (snapshots.length === 0) {
    return 'No file snapshots have been recorded for this session yet. Snapshots are taken automatically before write/edit tool calls.';
  }
  const lines = [
    `File snapshots for this session (newest first, ${snapshots.length} shown):`,
    'Rewinding to a snapshot restores every file touched at or after it to the state before that tool call; this overwrites newer edits and cannot be undone.',
  ];
  snapshots.forEach((snapshot, index) => {
    const call = snapshot.callId ? ` call=${snapshot.callId}` : '';
    lines.push(`${index + 1}. id=${snapshot.id} time=${formatTime(snapshot.createdAt)} tool=${snapshot.toolName || 'unknown'}${call}`);
    lines.push(...formatSnapshotFiles(snapshot));
  });
  return lines.join('\n');
}

export function formatRewindResultText(result: FileRewindResult): string {
  const lines = [
    `Rewind to snapshot ${result.snapshotId} completed.`,
    `Restored: ${result.restored.length}, deleted: ${result.deleted.length}, unchanged: ${result.unchanged.length}, skipped: ${result.skipped.length}.`,
  ];
  if (result.restored.length > 0) {
    lines.push('Restored files:');
    lines.push(...result.restored.map(filePath => `  - ${filePath}`));
  }
  if (result.deleted.length > 0) {
    lines.push('Deleted files (they did not exist before that call):');
    lines.push(...result.deleted.map(filePath => `  - ${filePath}`));
  }
  if (result.skipped.length > 0) {
    lines.push('Skipped files (not restored):');
    lines.push(...result.skipped.map(entry => `  - ${entry.path} (${entry.reason})`));
  }
  lines.push('Re-check the affected files and re-run any relevant tests; only files recorded in snapshots were touched.');
  return lines.join('\n');
}

/**
 * Main-process handler for `/dsh-bridge/file-snapshot`. Captures the pre-call
 * state of mutation targets before the tool body runs.
 */
export function createDshFileSnapshotHandler(options: FileHistoryToolOptions) {
  return async (request: DshBridgeFileSnapshotRequest): Promise<{ ok: true; snapshotId?: string; skipped?: true }> => {
    const key = resolveFileSnapshotKey(request.coworkSessionId, request.sessionId);
    if (!key || !Array.isArray(request.paths) || request.paths.length === 0) {
      return { ok: true, skipped: true };
    }
    try {
      const record = await options.service.capture({
        key,
        toolName: typeof request.toolName === 'string' ? request.toolName : '',
        ...(request.callId ? { callId: request.callId } : {}),
        paths: request.paths,
        ...(request.workdir ? { workdir: request.workdir } : {}),
      });
      return record ? { ok: true, snapshotId: record.id } : { ok: true, skipped: true };
    } catch (error) {
      console.warn(
        `[FileSnapshots] capture failed for tool "${request.toolName}": ${error instanceof Error ? error.message : String(error)}`,
      );
      return { ok: true, skipped: true };
    }
  };
}

/** Host tool provider exposing `lobster_rewind_files` to the DSH model. */
export function createDshFileHistoryProvider(options: FileHistoryToolOptions): HostToolProvider {
  return {
    listDescriptors: () => [REWIND_FILES_TOOL_DESCRIPTOR],
    async execute(toolName, args, context) {
      if (toolName !== DSH_REWIND_FILES_TOOL) {
        throw new Error(`Unsupported file history tool: "${toolName}"`);
      }
      const key = resolveFileSnapshotKey(context.coworkSessionId, context.sessionId);
      if (!key) throw new Error('File snapshots require an active session.');
      const action = typeof args?.action === 'string' ? args.action.trim() : '';
      if (action === 'list') {
        const snapshots = await options.service.list(key);
        return { ok: true, text: formatSnapshotListText(snapshots), snapshots };
      }
      if (action === 'rewind') {
        const snapshotId = typeof args?.snapshot_id === 'string' ? args.snapshot_id.trim() : '';
        if (!snapshotId) throw new Error('`snapshot_id` is required for action "rewind". Get one from action "list".');
        const result = await options.service.rewind(key, snapshotId);
        console.log(
          `[FileSnapshots] rewound ${context.coworkSessionId || context.sessionId || 'session'} to ${snapshotId}: `
          + `restored=${result.restored.length} deleted=${result.deleted.length} skipped=${result.skipped.length}`,
        );
        return { ok: true, text: formatRewindResultText(result), result };
      }
      throw new Error('`action` must be "list" or "rewind".');
    },
  };
}
