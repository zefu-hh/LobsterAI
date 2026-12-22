import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { DSH_REWIND_FILES_TOOL, DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { FileSnapshotService } from '../fileSnapshots/fileSnapshotService';
import {
  createDshFileHistoryProvider,
  createDshFileSnapshotHandler,
  REWIND_FILES_TOOL_DESCRIPTOR,
} from './dshFileHistoryTool';
import { evaluateDshToolApproval } from './dshHostBridgeWiring';

let tempRoot: string;
let workspace: string;
let service: FileSnapshotService;
let counter = 0;

beforeEach(() => {
  tempRoot = mkdtempSync(path.join(tmpdir(), 'dsh-file-history-'));
  workspace = path.join(tempRoot, 'workspace');
  mkdirSync(workspace, { recursive: true });
  counter = 0;
  service = new FileSnapshotService({
    rootDir: path.join(tempRoot, 'store'),
    idFactory: () => `history-${++counter}`,
    now: () => 1_800_000_000_000 + counter,
  });
});

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('file snapshot bridge handler', () => {
  test('captures files relative to the tool workdir and skips empty requests', async () => {
    const handler = createDshFileSnapshotHandler({ service });
    const file = path.join(workspace, 'app.ts');
    writeFileSync(file, 'v1', 'utf8');

    const captured = await handler({
      coworkSessionId: 'cw-1',
      sessionId: 'dsh-1',
      callId: 'call-9',
      toolName: 'edit',
      workdir: workspace,
      paths: ['app.ts'],
    });
    expect(captured).toEqual({ ok: true, snapshotId: 'history-1' });
    expect(await handler({ sessionId: 'dsh-1', toolName: 'edit', paths: [] })).toEqual({ ok: true, skipped: true });
    expect(await handler({ toolName: 'edit', paths: [file] })).toEqual({ ok: true, skipped: true });
  });
});

describe('lobster_rewind_files host tool', () => {
  test('lists snapshots newest first and rewinds files to an earlier snapshot', async () => {
    const provider = createDshFileHistoryProvider({ service });
    const context = { coworkSessionId: 'cw-1', sessionId: 'sess-1', agentId: 'main' };
    expect(provider.listDescriptors()).toEqual([REWIND_FILES_TOOL_DESCRIPTOR]);

    const file = path.join(workspace, 'main.ts');
    writeFileSync(file, 'one', 'utf8');
    await service.capture({ key: 'cowork:cw-1', toolName: 'edit', callId: 'call-a', paths: [file] });
    writeFileSync(file, 'two', 'utf8');
    await service.capture({ key: 'cowork:cw-1', toolName: 'write', callId: 'call-b', paths: [file] });
    writeFileSync(file, 'three', 'utf8');

    const listed = await provider.execute(DSH_REWIND_FILES_TOOL, { action: 'list' }, context) as { ok: boolean; text: string };
    expect(listed.ok).toBe(true);
    expect(listed.text).toContain('history-2');
    expect(listed.text).toContain('history-1');
    expect(listed.text.indexOf('history-2')).toBeLessThan(listed.text.indexOf('history-1'));
    expect(listed.text).toContain('tool=write call=call-b');

    const rewound = await provider.execute(DSH_REWIND_FILES_TOOL, { action: 'rewind', snapshot_id: 'history-1' }, context) as { ok: boolean; text: string };
    expect(rewound.ok).toBe(true);
    expect(rewound.text).toContain('Rewind to snapshot history-1 completed.');
    expect(rewound.text).toContain('Restored: 1');
    expect(rewound.text).toContain(file);
    expect(readFileSync(file, 'utf8')).toBe('one');
  });

  test('renders an empty list and validates tool arguments', async () => {
    const provider = createDshFileHistoryProvider({ service });
    const context = { coworkSessionId: 'cw-empty', agentId: 'main' };
    const empty = await provider.execute(DSH_REWIND_FILES_TOOL, { action: 'list' }, context) as { text: string };
    expect(empty.text).toContain('No file snapshots have been recorded');

    await expect(provider.execute(DSH_REWIND_FILES_TOOL, { action: 'rewind' }, context)).rejects.toThrow(/snapshot_id/);
    await expect(provider.execute(DSH_REWIND_FILES_TOOL, { action: 'other' }, context)).rejects.toThrow(/must be "list" or "rewind"/);
    await expect(provider.execute('some_other_tool', { action: 'list' }, context)).rejects.toThrow(/Unsupported file history tool/);
    await expect(provider.execute(DSH_REWIND_FILES_TOOL, { action: 'list' }, { agentId: 'main' })).rejects.toThrow(/active session/);
  });
});

describe('approval policy for lobster_rewind_files', () => {
  const base = {
    toolName: DSH_REWIND_FILES_TOOL,
    args: { action: 'rewind', snapshot_id: 'history-1' },
    agentId: 'main',
    sessionId: 'sess-1',
    coworkSessionId: 'cw-1',
  };

  test('requires confirmation in workspace-write sessions', () => {
    const decision = evaluateDshToolApproval({ ...base, permissionPreset: DshPermissionPreset.WorkspaceWrite });
    expect(decision).toMatchObject({ kind: 'ask' });
    expect(decision).not.toHaveProperty('askScope');
  });

  test('denies read-only and remote sessions, allows full access and persisted rules', () => {
    expect(evaluateDshToolApproval({ ...base, permissionPreset: DshPermissionPreset.ReadOnly }).kind).toBe('deny');
    expect(evaluateDshToolApproval({
      ...base,
      permissionPreset: DshPermissionPreset.WorkspaceWrite,
      remoteRequestId: 'remote-1',
    }).kind).toBe('deny');
    expect(evaluateDshToolApproval({ ...base, permissionPreset: DshPermissionPreset.FullAccess }).kind).toBe('allow');

    const allowRules = {
      isToolAllowedAlways: (request: { toolName: string }) => request.toolName === DSH_REWIND_FILES_TOOL,
    };
    expect(evaluateDshToolApproval(
      { ...base, permissionPreset: DshPermissionPreset.WorkspaceWrite },
      allowRules,
    ).kind).toBe('allow');
  });
});
