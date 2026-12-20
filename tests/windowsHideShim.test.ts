import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';

import { expect, test } from 'vitest';

// The preload is a packaged resource. Run it in an isolated process with fake
// child_process launches so we can inspect the exact options npm/npx would pass
// to cmd.exe without creating real windows or processes.
const shim = resolve('resources/connector-cli/windows-hide.cjs');

type Call = { method: string; args: unknown[] };

function optionsOf(call: Call): Record<string, unknown> {
  const options = call.args.find((arg) => arg !== null && typeof arg === 'object' && !Array.isArray(arg));
  expect(options).toBeTruthy();
  return options as Record<string, unknown>;
}

function inspect(mode: 'non-tty' | 'tty', lifecycleEvent = 'npx'): Call[] {
  const launcher = `
    const cp = require('node:child_process');
    const { PassThrough } = require('node:stream');
    const calls = [];
    const fakeChild = () => ({
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      once() {},
    });
    cp.spawn = (...args) => { calls.push({ method: 'spawn', args }); return fakeChild(); };
    cp.spawnSync = (...args) => { calls.push({ method: 'spawnSync', args }); return { status: 0 }; };
    cp.execFileSync = (...args) => { calls.push({ method: 'execFileSync', args }); return Buffer.alloc(0); };
    cp.exec = (...args) => { calls.push({ method: 'exec', args }); return fakeChild(); };
    cp.execFile = (...args) => { calls.push({ method: 'execFile', args }); return fakeChild(); };
    cp.execSync = (...args) => { calls.push({ method: 'execSync', args }); return Buffer.alloc(0); };
    cp.fork = (...args) => { calls.push({ method: 'fork', args }); return fakeChild(); };
    if (${JSON.stringify(mode)} === 'tty') {
      process.stdin.isTTY = true;
      process.stdout.isTTY = true;
      process.stderr.isTTY = true;
    }
    require(process.argv[2]);
    const env = { npm_lifecycle_event: ${JSON.stringify(lifecycleEvent)} };
    cp.spawn('tool.exe', ['a'], {});
    cp.spawn('cmd.exe', ['/c', 'x'], { stdio: 'inherit', env });
    cp.spawnSync('tool.exe', ['a'], {});
    cp.execFileSync('tool.exe', ['a'], {});
    cp.exec('echo hi', {});
    cp.execSync('echo hi', {});
    cp.execFile('tool.exe', ['a'], {}, () => {});
    cp.fork('worker.js', [], {});
    process.stdout.write(JSON.stringify(calls));
  `;
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'win-hide-shim-'));
  const probe = join(dir, 'probe.cjs');
  fs.writeFileSync(probe, launcher);
  try {
    const output = execFileSync(process.execPath, [probe, shim], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    return JSON.parse(output) as Call[];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('forces windowsHide on every child_process launch API', () => {
  const calls = inspect('non-tty');
  expect(calls.map(call => call.method)).toEqual([
    'spawn', 'spawn', 'spawnSync', 'execFileSync', 'exec', 'execSync', 'execFile', 'fork',
  ]);
  for (const call of calls) {
    expect(optionsOf(call).windowsHide).toBe(true);
  }
});

test('relays any npm lifecycle cmd.exe shell through pipes only outside a TTY', () => {
  for (const event of ['npx', 'test', 'run-script', 'install', 'prepublishOnly']) {
    const shell = inspect('non-tty', event)[1];
    expect(shell.args[0]).toBe('cmd.exe');
    expect((shell.args.at(-1) as { stdio: string }).stdio).toBe('pipe');
  }

  const ttyShell = inspect('tty', 'test')[1];
  expect(ttyShell.args[0]).toBe('cmd.exe');
  expect((ttyShell.args.at(-1) as { stdio: string }).stdio).toBe('inherit');
});

test('leaves stdio untouched for cmd.exe spawned outside an npm lifecycle', () => {
  const launcher = `
    const cp = require('node:child_process');
    const { PassThrough } = require('node:stream');
    const fakeChild = () => ({ stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), once() {} });
    cp.spawn = (...args) => { process.stdout.write(JSON.stringify(args.at(-1))); return fakeChild(); };
    require(process.argv[1]);
    cp.spawn('cmd.exe', ['/c', 'x'], { stdio: 'inherit' });
  `;
  const output = execFileSync(process.execPath, ['-e', launcher, shim], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  expect(JSON.parse(output)).toMatchObject({ stdio: 'inherit', windowsHide: true });
});

test('preserves promisified exec and execFile results and child options', () => {
  const launcher = `
    const cp = require('node:child_process');
    const util = require('node:util');
    const calls = [];
    function fake(method) {
      return (...args) => {
        const callback = args.find(arg => typeof arg === 'function');
        const options = args.find(arg => arg && typeof arg === 'object' && !Array.isArray(arg));
        calls.push({ method, options });
        callback(null, 'OUT-' + method, 'ERR-' + method);
        return {};
      };
    }
    cp.exec = fake('exec');
    cp.execFile = fake('execFile');
    require(process.argv[1]);
    (async () => {
      const execResult = await util.promisify(cp.exec)('echo hi', { encoding: 'utf8' });
      const fileResult = await util.promisify(cp.execFile)('tool.exe', ['a'], { encoding: 'utf8' });
      process.stdout.write(JSON.stringify({ calls, execResult, fileResult }));
    })();
  `;
  const output = execFileSync(process.execPath, ['-e', launcher, shim], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  const parsed = JSON.parse(output) as {
    calls: Array<{ method: string; options: Record<string, unknown> }>;
    execResult: { stdout: string; stderr: string };
    fileResult: { stdout: string; stderr: string };
  };
  expect(parsed.calls.map(call => call.method)).toEqual(['exec', 'execFile']);
  for (const call of parsed.calls) expect(call.options.windowsHide).toBe(true);
  expect(parsed.execResult).toEqual({ stdout: 'OUT-exec', stderr: 'ERR-exec' });
  expect(parsed.fileResult).toEqual({ stdout: 'OUT-execFile', stderr: 'ERR-execFile' });
});

test('never accumulates the NODE_OPTIONS preload when loaded repeatedly', () => {
  const launcher = `
    require(process.argv[1]);
    delete require.cache[require.resolve(process.argv[1])];
    require(process.argv[1]);
    process.stdout.write(JSON.stringify({
      node: process.env.NODE_OPTIONS,
      npm: process.env.npm_config_node_options,
    }));
  `;
  // Loaded four times: twice by Node (NODE_OPTIONS + CLI --require) and twice
  // by explicit require. withPreload() must still leave a single occurrence.
  const output = execFileSync(process.execPath, ['--require', shim, '-e', launcher, shim], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: `--no-warnings --require="${shim.replace(/\\/g, '/')}"` },
  });
  const { node, npm } = JSON.parse(output) as { node: string; npm: string };
  expect(node.split('windows-hide.cjs').length - 1).toBe(1);
  expect(npm.split('windows-hide.cjs').length - 1).toBe(1);
});
