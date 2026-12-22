import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  FILE_SNAPSHOT_SKIP_REASON,
  FileSnapshotService,
  resolveFileSnapshotKey,
} from './fileSnapshotService';

let tempRoot: string;
let workspace: string;
let storeRoot: string;
let sequence: number;

function createService(options: Partial<ConstructorParameters<typeof FileSnapshotService>[0]> = {}) {
  return new FileSnapshotService({
    rootDir: storeRoot,
    maxSnapshotsPerSession: 5,
    maxFileBytes: 1024 * 1024,
    idFactory: () => `snap-${++sequence}`,
    now: () => 1_800_000_000_000 + sequence,
    ...options,
  });
}

beforeEach(() => {
  tempRoot = mkdtempSync(path.join(tmpdir(), 'file-snapshot-service-'));
  workspace = path.join(tempRoot, 'workspace');
  storeRoot = path.join(tempRoot, 'store');
  mkdirSync(workspace, { recursive: true });
  sequence = 0;
});

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('FileSnapshotService capture and list', () => {
  test('resolves scope keys from cowork or DSH session ids', () => {
    expect(resolveFileSnapshotKey('cw-1', 'dsh-1')).toBe('cowork:cw-1');
    expect(resolveFileSnapshotKey('  ', 'dsh-2')).toBe('dsh:dsh-2');
    expect(resolveFileSnapshotKey(undefined, undefined)).toBe('');
  });

  test('captures existing and missing files and lists newest first', async () => {
    const service = createService();
    const app = path.join(workspace, 'app.ts');
    const fresh = path.join(workspace, 'new.ts');
    writeFileSync(app, 'v1', 'utf8');

    const first = await service.capture({
      key: 'cowork:cw-1',
      toolName: 'edit',
      callId: 'call-1',
      paths: ['app.ts', 'new.ts', path.join(workspace, 'app.ts')],
      workdir: workspace,
    });
    expect(first).not.toBeNull();
    expect(first).toMatchObject({ id: 'snap-1', seq: 1, toolName: 'edit', callId: 'call-1' });
    expect(first?.files).toEqual([
      { path: app, existed: true, sha256: createHash('sha256').update('v1').digest('hex'), size: 2 },
      { path: fresh, existed: false },
    ]);

    writeFileSync(app, 'v2', 'utf8');
    const second = await service.capture({ key: 'cowork:cw-1', toolName: 'write', paths: [app] });
    expect(second?.seq).toBe(2);

    const listed = await service.list('cowork:cw-1');
    expect(listed.map(item => item.id)).toEqual(['snap-2', 'snap-1']);
    expect(listed[0].files[0]).toMatchObject({ path: app, existed: true, size: 2 });
    expect(listed[1].files[0]).not.toHaveProperty('sha256');
    expect(await service.list('cowork:unknown')).toEqual([]);
  });

  test('skips non-regular, oversized, and unreadable entries while keeping usable ones', async () => {
    const service = createService({ maxFileBytes: 8 });
    const ok = path.join(workspace, 'ok.txt');
    const big = path.join(workspace, 'big.txt');
    const dir = path.join(workspace, 'folder');
    writeFileSync(ok, 'small', 'utf8');
    writeFileSync(big, 'way too large content', 'utf8');
    mkdirSync(dir);

    const record = await service.capture({
      key: 'cowork:cw-1',
      toolName: 'edit',
      paths: [big, dir, path.join(workspace, 'missing.txt'), ok],
    });
    expect(record?.files).toEqual([
      { path: big, existed: true, size: 21, skipped: FILE_SNAPSHOT_SKIP_REASON.TooLarge },
      { path: dir, existed: false, skipped: FILE_SNAPSHOT_SKIP_REASON.NotFile },
      { path: path.join(workspace, 'missing.txt'), existed: false },
      { path: ok, existed: true, sha256: expect.stringMatching(/^[a-f0-9]{64}$/), size: 5 },
    ]);

    const empty = await service.capture({ key: 'cowork:cw-1', toolName: 'edit', paths: [''] });
    expect(empty).toBeNull();
    const relativeWithoutWorkdir = await service.capture({ key: 'cowork:cw-1', toolName: 'edit', paths: ['rel.txt'] });
    expect(relativeWithoutWorkdir).toBeNull();
  });

  test('caps snapshots per session and collects orphaned blobs', async () => {
    const service = createService({ maxSnapshotsPerSession: 2 });
    const file = path.join(workspace, 'a.txt');
    for (let index = 0; index < 4; index += 1) {
      writeFileSync(file, `version-${index}`, 'utf8');
      await service.capture({ key: 'cowork:cw-1', toolName: 'edit', paths: [file] });
    }
    const listed = await service.list('cowork:cw-1');
    expect(listed.map(item => item.seq)).toEqual([4, 3]);
    // Blobs referenced only by the pruned snapshots are garbage-collected.
    const blobsDir = path.join(storeRoot, 'blobs');
    const blobFor = (version: string) => path.join(blobsDir, createHash('sha256').update(version).digest('hex'));
    expect(existsSync(blobFor('version-0'))).toBe(false);
    expect(existsSync(blobFor('version-1'))).toBe(false);
    expect(existsSync(blobFor('version-2'))).toBe(true);
    expect(existsSync(blobFor('version-3'))).toBe(true);
  });

  test('caps files per snapshot', async () => {
    const service = createService({ maxFilesPerSnapshot: 2 });
    const files = ['a.txt', 'b.txt', 'c.txt'].map(name => {
      const file = path.join(workspace, name);
      writeFileSync(file, name, 'utf8');
      return file;
    });
    const record = await service.capture({ key: 'cowork:cw-1', toolName: 'edit', paths: files });
    expect(record?.files.map(entry => entry.path)).toEqual([files[0], files[1]]);
  });
});

describe('FileSnapshotService rewind', () => {
  test('restores files touched at or after the target snapshot and deletes newly created files', async () => {
    const service = createService();
    const key = 'cowork:cw-1';
    const app = path.join(workspace, 'app.ts');
    const later = path.join(workspace, 'later.ts');
    const untouched = path.join(workspace, 'untouched.ts');
    const created = path.join(workspace, 'created.ts');
    writeFileSync(app, 'original', 'utf8');
    writeFileSync(untouched, 'keep', 'utf8');
    writeFileSync(later, 'later-original', 'utf8');

    // Snapshot 1: before editing app.ts (created.ts does not exist yet).
    const s1 = await service.capture({ key, toolName: 'edit', paths: [app, created] });
    writeFileSync(app, 'app-v2', 'utf8');
    writeFileSync(created, 'new file', 'utf8');

    // Snapshot 2: before editing later.ts (first touched after s1).
    const s2 = await service.capture({ key, toolName: 'edit', paths: [later] });
    writeFileSync(later, 'later-v2', 'utf8');

    // Rewinding to s1 restores app.ts to "original", deletes created.ts, and
    // puts later.ts back to its state before its first edit after s1.
    const result = await service.rewind(key, s1!.id);
    expect(readFileSync(app, 'utf8')).toBe('original');
    expect(existsSync(created)).toBe(false);
    expect(readFileSync(later, 'utf8')).toBe('later-original');
    expect(readFileSync(untouched, 'utf8')).toBe('keep');
    expect(result.restored.sort()).toEqual([app, later].sort());
    expect(result.deleted).toEqual([created]);
    expect(result.unchanged).toEqual([]);

    // The recorded snapshots stay available; rewinding again is a no-op.
    const again = await service.rewind(key, s1!.id);
    expect(again.restored).toEqual([]);
    expect(again.deleted).toEqual([]);
    expect(again.unchanged.sort()).toEqual([app, created, later].sort());

    // Rewinding to s2 only affects snapshot 2's file.
    writeFileSync(later, 'later-v3', 'utf8');
    const partial = await service.rewind(key, s2!.id);
    expect(readFileSync(later, 'utf8')).toBe('later-original');
    expect(partial.restored).toEqual([later]);
  });

  test('reports missing, corrupt, skipped, and path-changed entries without touching them', async () => {
    const service = createService({ maxFileBytes: 4 });
    const key = 'cowork:cw-1';
    const good = path.join(workspace, 'good.txt');
    const corrupt = path.join(workspace, 'corrupt.txt');
    const missingBlob = path.join(workspace, 'missing-blob.txt');
    const big = path.join(workspace, 'big.txt');
    writeFileSync(good, 'ab', 'utf8');
    writeFileSync(corrupt, 'cd', 'utf8');
    writeFileSync(missingBlob, 'ef', 'utf8');
    writeFileSync(big, 'too-large', 'utf8');

    const snapshot = await service.capture({ key, toolName: 'edit', paths: [good, corrupt, missingBlob, big] });
    expect(snapshot).not.toBeNull();
    writeFileSync(good, 'changed', 'utf8');
    writeFileSync(corrupt, 'changed', 'utf8');
    writeFileSync(missingBlob, 'changed', 'utf8');
    writeFileSync(big, 'changed', 'utf8');

    const blobFor = (content: string) => createHash('sha256').update(content).digest('hex');
    writeFileSync(path.join(storeRoot, 'blobs', blobFor('cd')), 'zz', 'utf8');
    unlinkSync(path.join(storeRoot, 'blobs', blobFor('ef')));

    const result = await service.rewind(key, snapshot!.id);
    expect(readFileSync(good, 'utf8')).toBe('ab');
    expect(readFileSync(corrupt, 'utf8')).toBe('changed');
    expect(readFileSync(missingBlob, 'utf8')).toBe('changed');
    expect(readFileSync(big, 'utf8')).toBe('changed');
    expect(result.restored).toEqual([good]);
    expect(result.skipped).toEqual(expect.arrayContaining([
      { path: corrupt, reason: FILE_SNAPSHOT_SKIP_REASON.BlobCorrupt },
      { path: missingBlob, reason: FILE_SNAPSHOT_SKIP_REASON.MissingBlob },
      { path: big, reason: FILE_SNAPSHOT_SKIP_REASON.TooLarge },
    ]));
  });

  test('refuses to write through a path that became a directory and rejects unknown snapshots', async () => {
    const service = createService();
    const key = 'cowork:cw-1';
    const target = path.join(workspace, 'target.txt');
    writeFileSync(target, 'original', 'utf8');
    const snapshot = await service.capture({ key, toolName: 'edit', paths: [target] });
    rmSync(target, { force: true });
    mkdirSync(target);
    const result = await service.rewind(key, snapshot!.id);
    expect(result.restored).toEqual([]);
    expect(result.skipped).toEqual([{ path: target, reason: FILE_SNAPSHOT_SKIP_REASON.PathChanged }]);

    await expect(service.rewind(key, 'missing-id')).rejects.toThrow(/not found/i);
    await expect(service.rewind('', snapshot!.id)).rejects.toThrow(/required/i);
  });

  test.skipIf(process.platform === 'win32')('skips symlinked targets at capture and rewind', async () => {
    const service = createService();
    const key = 'cowork:cw-1';
    const real = path.join(workspace, 'real.txt');
    const link = path.join(workspace, 'link.txt');
    writeFileSync(real, 'real', 'utf8');
    symlinkSync(real, link);

    const snapshot = await service.capture({ key, toolName: 'edit', paths: [link, real] });
    expect(snapshot?.files[0]).toEqual({ path: link, existed: false, skipped: FILE_SNAPSHOT_SKIP_REASON.Symlink });
    writeFileSync(real, 'changed', 'utf8');
    writeFileSync(link, 'changed-through-link', 'utf8');
    const result = await service.rewind(key, snapshot!.id);
    expect(result.skipped).toEqual([{ path: link, reason: FILE_SNAPSHOT_SKIP_REASON.Symlink }]);
    expect(readFileSync(real, 'utf8')).toBe('real');
  });
});
