import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

import { expect, test } from 'vitest';

// The preload is a packaged resource. Run it in an isolated process with fake
// child_process launches so we can inspect the exact options npm/npx would pass
// to cmd.exe without creating real windows or processes.
const shim = resolve('resources/connector-cli/windows-hide.cjs');

type Call = { method: string; args: unknown[] };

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
    if (${JSON.stringify(mode)} === 'tty') {
      process.stdin.isTTY = true;
      process.stdout.isTTY = true;
      process.stderr.isTTY = true;
    }
    require(process.argv[1]);
    const env = { npm_lifecycle_event: ${JSON.stringify(lifecycleEvent)} };
    cp.spawn('tool.exe', ['a'], { stdio: 'inherit', env });
    cp.spawn('cmd.exe', ['/c', 'x'], { stdio: 'inherit', env });
    cp.spawnSync('tool.exe', ['a'], {});
    cp.execFileSync('tool.exe', ['a'], {});
    process.stdout.write(JSON.stringify(calls));
  `;
  const output = execFileSync(process.execPath, ['-e', launcher, shim], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  return JSON.parse(output) as Call[];
}

test('forces windowsHide on spawn, spawnSync and execFileSync', () => {
  const calls = inspect('non-tty');
  expect(calls.map(call => call.method)).toEqual(['spawn', 'spawn', 'spawnSync', 'execFileSync']);
  for (const call of calls) {
    expect((call.args.at(-1) as { windowsHide: boolean }).windowsHide).toBe(true);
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
