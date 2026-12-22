// Per-session pre-mutation file snapshots and file-level rewind.
//
// Before a mutating tool call, a host plugin asks main to record the pre-call
// state of the target files. Each snapshot stores content-addressed blobs for
// existing files and an `existed: false` marker for files that did not exist.
// Rewinding to a snapshot restores every file touched at or after it to the
// earliest recorded pre-state, leaving untouched files alone.

import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const FILE_SNAPSHOT_DEFAULTS = {
  maxSnapshotsPerSession: 100,
  maxFileBytes: 5 * 1024 * 1024,
  maxFilesPerSnapshot: 20,
  listLimit: 50,
} as const;

export const FILE_SNAPSHOT_SKIP_REASON = {
  TooLarge: 'too-large',
  Symlink: 'symlink',
  NotFile: 'not-file',
  Unreadable: 'unreadable',
  Limit: 'limit',
  MissingBlob: 'missing-blob',
  BlobCorrupt: 'blob-corrupt',
  PathChanged: 'path-changed',
  StatFailed: 'stat-failed',
  WriteFailed: 'write-failed',
  DeleteFailed: 'delete-failed',
} as const;

export interface FileSnapshotFileEntry {
  path: string;
  existed: boolean;
  sha256?: string;
  size?: number;
  skipped?: string;
}

export interface FileSnapshotRecord {
  id: string;
  seq: number;
  createdAt: number;
  toolName: string;
  callId?: string;
  files: FileSnapshotFileEntry[];
}

export interface FileSnapshotSummary {
  id: string;
  seq: number;
  createdAt: number;
  toolName: string;
  callId?: string;
  files: Array<{ path: string; existed: boolean; size?: number; skipped?: string }>;
}

export interface FileSnapshotCaptureInput {
  key: string;
  toolName: string;
  callId?: string;
  paths: readonly string[];
  workdir?: string;
}

export interface FileRewindResult {
  snapshotId: string;
  restored: string[];
  deleted: string[];
  unchanged: string[];
  skipped: Array<{ path: string; reason: string }>;
}

export interface FileSnapshotServiceOptions {
  rootDir: string;
  maxSnapshotsPerSession?: number;
  maxFileBytes?: number;
  maxFilesPerSnapshot?: number;
  now?: () => number;
  idFactory?: () => string;
}

/** Shared snapshot scope key for the bridge handler and the rewind tool. */
export function resolveFileSnapshotKey(coworkSessionId?: string | null, sessionId?: string | null): string {
  const cowork = typeof coworkSessionId === 'string' ? coworkSessionId.trim() : '';
  if (cowork) return `cowork:${cowork}`;
  const dsh = typeof sessionId === 'string' ? sessionId.trim() : '';
  return dsh ? `dsh:${dsh}` : '';
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function scopeDirName(key: string): string {
  const safe = key.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'session';
  return `${safe}-${sha256Hex(key).slice(0, 16)}`;
}

async function writeFileAtomic(filePath: string, data: Buffer | string): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await fs.promises.writeFile(tmp, data);
  try {
    await fs.promises.rename(tmp, filePath);
  } catch (error) {
    await fs.promises.rm(tmp, { force: true }).catch((): undefined => undefined);
    throw error;
  }
}

async function readFileIfExists(filePath: string): Promise<Buffer | null> {
  try {
    return await fs.promises.readFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * File snapshot store owned by main. All operations are serialized so
 * concurrent tool calls and explicit rewinds never interleave metadata writes.
 */
export class FileSnapshotService {
  private readonly rootDir: string;
  private readonly sessionsRoot: string;
  private readonly blobsRoot: string;
  private readonly maxSnapshots: number;
  private readonly maxFileBytes: number;
  private readonly maxFiles: number;
  private readonly now: () => number;
  private readonly idFactory: () => string;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(options: FileSnapshotServiceOptions) {
    this.rootDir = options.rootDir;
    this.sessionsRoot = path.join(this.rootDir, 'sessions');
    this.blobsRoot = path.join(this.rootDir, 'blobs');
    this.maxSnapshots = Math.max(1, options.maxSnapshotsPerSession ?? FILE_SNAPSHOT_DEFAULTS.maxSnapshotsPerSession);
    this.maxFileBytes = Math.max(1, options.maxFileBytes ?? FILE_SNAPSHOT_DEFAULTS.maxFileBytes);
    this.maxFiles = Math.max(1, options.maxFilesPerSnapshot ?? FILE_SNAPSHOT_DEFAULTS.maxFilesPerSnapshot);
    this.now = options.now ?? Date.now;
    this.idFactory = options.idFactory ?? randomUUID;
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation);
    this.tail = next.then((): undefined => undefined, (): undefined => undefined);
    return next;
  }

  private metadataPath(key: string): string {
    return path.join(this.sessionsRoot, scopeDirName(key), 'snapshots.json');
  }

  private blobPath(hash: string): string {
    return path.join(this.blobsRoot, hash);
  }

  private async readRecords(key: string): Promise<FileSnapshotRecord[]> {
    let raw: string;
    try {
      raw = await fs.promises.readFile(this.metadataPath(key), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      throw error;
    }
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed as FileSnapshotRecord[] : [];
    } catch {
      return [];
    }
  }

  private async writeRecords(key: string, records: FileSnapshotRecord[]): Promise<void> {
    await writeFileAtomic(this.metadataPath(key), JSON.stringify(records));
  }

  private async storeBlob(data: Buffer, hash: string): Promise<void> {
    const target = this.blobPath(hash);
    if (await fs.promises.stat(target).then(() => true, () => false)) return;
    await writeFileAtomic(target, data);
  }

  private async captureEntry(rawPath: string, workdir?: string): Promise<FileSnapshotFileEntry | null> {
    const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!trimmed) return null;
    const resolved = path.isAbsolute(trimmed)
      ? path.normalize(trimmed)
      : (workdir ? path.resolve(workdir, trimmed) : null);
    if (!resolved) return null;

    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(resolved);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { path: resolved, existed: false };
      return { path: resolved, existed: false, skipped: FILE_SNAPSHOT_SKIP_REASON.Unreadable };
    }
    if (stat.isSymbolicLink()) return { path: resolved, existed: false, skipped: FILE_SNAPSHOT_SKIP_REASON.Symlink };
    if (!stat.isFile()) return { path: resolved, existed: false, skipped: FILE_SNAPSHOT_SKIP_REASON.NotFile };
    if (!Number.isSafeInteger(stat.size) || stat.size > this.maxFileBytes) {
      return { path: resolved, existed: true, size: stat.size, skipped: FILE_SNAPSHOT_SKIP_REASON.TooLarge };
    }
    try {
      const data = await fs.promises.readFile(resolved);
      const hash = sha256Hex(data);
      await this.storeBlob(data, hash);
      return { path: resolved, existed: true, sha256: hash, size: data.length };
    } catch {
      return { path: resolved, existed: true, size: stat.size, skipped: FILE_SNAPSHOT_SKIP_REASON.Unreadable };
    }
  }

  /** Drop the oldest snapshots over the cap. Blobs are collected after the metadata is written. */
  private pruneRecords(records: FileSnapshotRecord[]): { kept: FileSnapshotRecord[]; pruned: boolean } {
    if (records.length <= this.maxSnapshots) return { kept: records, pruned: false };
    return { kept: records.slice(records.length - this.maxSnapshots), pruned: true };
  }

  private async collectOrphanBlobs(): Promise<void> {
    const referenced = new Set<string>();
    let sessionDirs: string[] = [];
    try {
      sessionDirs = await fs.promises.readdir(this.sessionsRoot);
    } catch {
      return;
    }
    for (const dir of sessionDirs) {
      let raw: string;
      try {
        raw = await fs.promises.readFile(path.join(this.sessionsRoot, dir, 'snapshots.json'), 'utf8');
      } catch {
        continue;
      }
      try {
        const records = JSON.parse(raw) as FileSnapshotRecord[];
        for (const record of Array.isArray(records) ? records : []) {
          for (const file of Array.isArray(record.files) ? record.files : []) {
            if (typeof file?.sha256 === 'string' && file.sha256) referenced.add(file.sha256);
          }
        }
      } catch {
        // Ignore unreadable metadata; its blobs stay until a later collection.
      }
    }
    let blobs: string[] = [];
    try {
      blobs = await fs.promises.readdir(this.blobsRoot);
    } catch {
      return;
    }
    for (const blob of blobs) {
      if (referenced.has(blob)) continue;
      await fs.promises.rm(path.join(this.blobsRoot, blob), { force: true }).catch((): undefined => undefined);
    }
  }

  /**
   * Record the pre-mutation state of the target files. Returns null when the
   * capture yields no usable entries (e.g. every path was skipped).
   */
  capture(input: FileSnapshotCaptureInput): Promise<FileSnapshotRecord | null> {
    return this.runExclusive(async () => {
      const key = input.key?.trim();
      if (!key || !Array.isArray(input.paths) || input.paths.length === 0) return null;
      const seen = new Set<string>();
      const files: FileSnapshotFileEntry[] = [];
      for (const raw of input.paths) {
        if (files.length >= this.maxFiles) break;
        const entry = await this.captureEntry(raw, input.workdir);
        if (!entry) continue;
        const dedupeKey = process.platform === 'win32' ? entry.path.toLowerCase() : entry.path;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        files.push(entry);
      }
      if (files.length === 0) return null;

      let records = await this.readRecords(key);
      const seq = (records[records.length - 1]?.seq ?? 0) + 1;
      const record: FileSnapshotRecord = {
        id: this.idFactory(),
        seq,
        createdAt: this.now(),
        toolName: typeof input.toolName === 'string' ? input.toolName : '',
        ...(typeof input.callId === 'string' && input.callId ? { callId: input.callId } : {}),
        files,
      };
      records = [...records, record];
      const { kept, pruned } = this.pruneRecords(records);
      await this.writeRecords(key, kept);
      if (pruned) {
        try {
          await this.collectOrphanBlobs();
        } catch {
          // Garbage collection is best-effort.
        }
      }
      return record;
    });
  }

  /** List snapshots for one scope, newest first. */
  list(key: string, limit = FILE_SNAPSHOT_DEFAULTS.listLimit): Promise<FileSnapshotSummary[]> {
    return this.runExclusive(async () => {
      const trimmed = key?.trim();
      if (!trimmed) return [];
      const records = await this.readRecords(trimmed);
      return records
        .slice()
        .reverse()
        .slice(0, Math.max(1, limit))
        .map(record => ({
          id: record.id,
          seq: record.seq,
          createdAt: record.createdAt,
          toolName: record.toolName,
          ...(record.callId ? { callId: record.callId } : {}),
          files: record.files.map(file => ({
            path: file.path,
            existed: file.existed,
            ...(typeof file.size === 'number' ? { size: file.size } : {}),
            ...(file.skipped ? { skipped: file.skipped } : {}),
          })),
        }));
    });
  }

  /**
   * Restore every file touched at or after `snapshotId` to its earliest
   * recorded pre-state. Files not touched after the snapshot are untouched.
   */
  rewind(key: string, snapshotId: string): Promise<FileRewindResult> {
    return this.runExclusive(async () => {
      const trimmedKey = key?.trim();
      const trimmedId = snapshotId?.trim();
      if (!trimmedKey || !trimmedId) throw new Error('A session and snapshot id are required to rewind files.');
      const records = await this.readRecords(trimmedKey);
      const targetIndex = records.findIndex(record => record.id === trimmedId);
      if (targetIndex < 0) throw new Error(`File snapshot "${trimmedId}" was not found for this session.`);

      /** Earliest pre-state recorded at or after the target snapshot, per path. */
      const plan = new Map<string, FileSnapshotFileEntry>();
      for (let index = targetIndex; index < records.length; index += 1) {
        for (const file of records[index].files) {
          const dedupeKey = process.platform === 'win32' ? file.path.toLowerCase() : file.path;
          if (!plan.has(dedupeKey)) plan.set(dedupeKey, file);
        }
      }

      const result: FileRewindResult = { snapshotId: trimmedId, restored: [], deleted: [], unchanged: [], skipped: [] };
      for (const entry of plan.values()) {
        if (entry.skipped) {
          result.skipped.push({ path: entry.path, reason: entry.skipped });
          continue;
        }
        let current: fs.Stats | null = null;
        try {
          current = await fs.promises.lstat(entry.path);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code !== 'ENOENT' && code !== 'ENOTDIR') {
            result.skipped.push({ path: entry.path, reason: FILE_SNAPSHOT_SKIP_REASON.StatFailed });
            continue;
          }
        }

        if (!entry.existed) {
          if (!current) {
            result.unchanged.push(entry.path);
            continue;
          }
          if (current.isSymbolicLink() || !current.isFile()) {
            result.skipped.push({ path: entry.path, reason: FILE_SNAPSHOT_SKIP_REASON.PathChanged });
            continue;
          }
          try {
            await fs.promises.unlink(entry.path);
            result.deleted.push(entry.path);
          } catch {
            result.skipped.push({ path: entry.path, reason: FILE_SNAPSHOT_SKIP_REASON.DeleteFailed });
          }
          continue;
        }

        if (!entry.sha256) {
          result.skipped.push({ path: entry.path, reason: FILE_SNAPSHOT_SKIP_REASON.MissingBlob });
          continue;
        }
        if (current && (current.isSymbolicLink() || !current.isFile())) {
          result.skipped.push({ path: entry.path, reason: FILE_SNAPSHOT_SKIP_REASON.PathChanged });
          continue;
        }
        let blob: Buffer | null;
        try {
          blob = await readFileIfExists(this.blobPath(entry.sha256));
        } catch {
          blob = null;
        }
        if (!blob) {
          result.skipped.push({ path: entry.path, reason: FILE_SNAPSHOT_SKIP_REASON.MissingBlob });
          continue;
        }
        if (sha256Hex(blob) !== entry.sha256) {
          result.skipped.push({ path: entry.path, reason: FILE_SNAPSHOT_SKIP_REASON.BlobCorrupt });
          continue;
        }
        if (current && current.size === blob.length) {
          try {
            const currentData = await fs.promises.readFile(entry.path);
            if (sha256Hex(currentData) === entry.sha256) {
              result.unchanged.push(entry.path);
              continue;
            }
          } catch {
            // Fall through to the write attempt.
          }
        }
        try {
          await writeFileAtomic(entry.path, blob);
          result.restored.push(entry.path);
        } catch {
          result.skipped.push({ path: entry.path, reason: FILE_SNAPSHOT_SKIP_REASON.WriteFailed });
        }
      }
      return result;
    });
  }
}
