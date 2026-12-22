import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

type PluginModule = {
  apply(ctx: unknown): void;
  name: string;
  inject: string[];
};

let plugin: PluginModule;
let tempRoot: string;
let workspace: string;
let server: http.Server | null = null;
let bridgeRequests: Array<{ pathname: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }> = [];
let serverResponse: { status: number; body: Record<string, unknown> } = { status: 200, body: { ok: true, snapshotId: 'snap-1' } };
let originalBridgeUrl: string | undefined;
let originalBridgeSecret: string | undefined;

beforeAll(async () => {
  plugin = await import(pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/file-snapshots.mjs')).href) as PluginModule;
  tempRoot = mkdtempSync(path.join(tmpdir(), 'dsh-file-snapshots-plugin-'));
  workspace = path.join(tempRoot, 'workspace');
  mkdirSync(workspace, { recursive: true });
});

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

beforeEach(async () => {
  bridgeRequests = [];
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try {
        bridgeRequests.push({
          pathname: new URL(req.url ?? '/', 'http://127.0.0.1').pathname,
          headers: req.headers,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>,
        });
      } catch {
        // Ignore malformed request bodies in the stub server.
      }
      res.writeHead(serverResponse.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(serverResponse.body));
    });
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  originalBridgeUrl = process.env.LOBSTERAI_DSH_BRIDGE_URL;
  originalBridgeSecret = process.env.LOBSTERAI_DSH_BRIDGE_SECRET;
  process.env.LOBSTERAI_DSH_BRIDGE_URL = `http://127.0.0.1:${port}`;
  process.env.LOBSTERAI_DSH_BRIDGE_SECRET = 'test-secret';
});

afterEach(async () => {
  if (originalBridgeUrl === undefined) delete process.env.LOBSTERAI_DSH_BRIDGE_URL;
  else process.env.LOBSTERAI_DSH_BRIDGE_URL = originalBridgeUrl;
  if (originalBridgeSecret === undefined) delete process.env.LOBSTERAI_DSH_BRIDGE_SECRET;
  else process.env.LOBSTERAI_DSH_BRIDGE_SECRET = originalBridgeSecret;
  if (server) {
    await new Promise<void>(resolve => server!.close(() => resolve()));
    server = null;
  }
});

function setupHandler() {
  let handler: ((exec: any, next: () => Promise<unknown>) => Promise<unknown>) | null = null;
  const ctx = {
    on(name: string, fn: (exec: any, next: () => Promise<unknown>) => Promise<unknown>) {
      if (name === 'tools/execute') handler = fn;
    },
    get: () => undefined,
    logger: { warn() {}, info() {} },
  };
  plugin.apply(ctx);
  expect(handler).not.toBeNull();
  return handler!;
}

function makeExec(overrides: Record<string, unknown> = {}) {
  return {
    name: 'edit',
    arguments: { file_path: 'notes.txt' },
    callId: 'call-1',
    signal: new AbortController().signal,
    agent: { session: { id: 'session-1', header: { cwd: workspace } } },
    ...overrides,
  };
}

describe('file-snapshots host plugin', () => {
  test('announces mutation targets to the bridge before executing the tool body', async () => {
    writeFileSync(path.join(workspace, 'notes.txt'), 'content', 'utf8');
    const handler = setupHandler();
    const next = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }], isError: false }));
    const result = await handler(makeExec(), next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ content: [{ type: 'text', text: 'ok' }], isError: false });
    expect(bridgeRequests).toHaveLength(1);
    expect(bridgeRequests[0].pathname).toBe('/dsh-bridge/file-snapshot');
    expect(bridgeRequests[0].headers.authorization).toBe('Bearer test-secret');
    expect(bridgeRequests[0].body).toMatchObject({
      sessionId: 'session-1',
      callId: 'call-1',
      toolName: 'edit',
      workdir: workspace,
      paths: [path.join(workspace, 'notes.txt')],
    });
  });

  test('skips non-mutation, remote-host, aborted, and target-less calls', async () => {
    const handler = setupHandler();
    const next = vi.fn(async () => ({ isError: false }));

    await handler(makeExec({ name: 'read', arguments: { file_path: 'notes.txt' } }), next);
    await handler(makeExec({ host: { id: 'remote' } }), next);
    const controller = new AbortController();
    controller.abort();
    await handler(makeExec({ signal: controller.signal }), next);
    await handler(makeExec({ arguments: {} }), next);

    expect(bridgeRequests).toHaveLength(0);
    expect(next).toHaveBeenCalledTimes(4);
  });

  test('is fail-soft when the bridge is unreachable or returns an error', async () => {
    serverResponse = { status: 500, body: { error: 'snapshot store offline' } };
    const handler = setupHandler();
    const next = vi.fn(async () => ({ isError: false, content: [{ type: 'text', text: 'still ran' }] }));
    const result = await handler(makeExec(), next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ isError: false, content: [{ type: 'text', text: 'still ran' }] });
    expect(bridgeRequests).toHaveLength(1);
  });
});
