import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const electronState = vi.hoisted(() => ({ isPackaged: false, name: 'LuxAI' }));

vi.mock('electron', () => ({
  app: {
    get isPackaged() { return electronState.isPackaged; },
    getName: () => electronState.name,
    getPath: () => appContents,
    getAppPath: () => hostProcess.cwd(),
  },
}));
vi.mock('./claudeSettings', () => ({}));
vi.mock('./coworkLogger', () => ({ coworkLog: vi.fn() }));
vi.mock('./pythonRuntime', () => ({}));
vi.mock('./systemProxy', () => ({}));

const hostProcess = process;
let appContents: string;

beforeEach(() => {
  vi.resetModules();
  electronState.isPackaged = false;
  electronState.name = 'LuxAI';
  appContents = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai electron runtime '));
  vi.stubGlobal('process', {
    ...hostProcess,
    platform: 'darwin',
    resourcesPath: path.join(appContents, 'Resources'),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(appContents, { recursive: true, force: true });
});

function createHelper(name: string): string {
  const executable = path.join(appContents, 'Frameworks', `${name}.app`, 'Contents', 'MacOS', name);
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, '');
  return executable;
}

describe('getElectronNodeRuntimePath', () => {
  test('uses the background Electron Helper in macOS development despite the product app name', async () => {
    createHelper('Electron Helper (Renderer)');
    const helper = createHelper('Electron Helper');
    const { getElectronNodeRuntimePath } = await import('./coworkUtil');

    expect(getElectronNodeRuntimePath()).toBe(helper);
  });

  test('keeps the product-specific helper for packaged macOS apps', async () => {
    electronState.isPackaged = true;
    electronState.name = 'Lobster AI';
    createHelper('Lobster AI Helper (Renderer)');
    const helper = createHelper('Lobster AI Helper');
    const { getElectronNodeRuntimePath } = await import('./coworkUtil');

    expect(getElectronNodeRuntimePath()).toBe(helper);
  });

  test('falls back to the current executable when no macOS helper is bundled', async () => {
    const { getElectronNodeRuntimePath } = await import('./coworkUtil');

    expect(getElectronNodeRuntimePath()).toBe(hostProcess.execPath);
  });

  test.each<NodeJS.Platform>(['win32', 'linux'])(
    'keeps the current executable on %s',
    async platform => {
      vi.stubGlobal('process', { ...process, platform });
      createHelper('Electron Helper');
      const { getElectronNodeRuntimePath } = await import('./coworkUtil');

      expect(getElectronNodeRuntimePath()).toBe(hostProcess.execPath);
    },
  );
});

test('Windows npx/npm dispatchers preload windows-hide unconditionally', async () => {
  vi.stubGlobal('process', { ...hostProcess, platform: 'win32' });
  const npmDir = path.join(appContents, '安装 目录', 'bin');
  fs.mkdirSync(npmDir, { recursive: true });
  const npx = path.join(npmDir, 'npx-cli.js');
  const npm = path.join(npmDir, 'npm-cli.js');
  const report = `
    console.log(JSON.stringify({
      argv: process.argv.slice(1),
      nodeOptions: process.env.NODE_OPTIONS,
      npmOptions: process.env.npm_config_node_options,
    }));
  `;
  fs.writeFileSync(npx, report);
  fs.writeFileSync(npm, report);

  const { ensureElectronNodeShim } = await import('./coworkUtil');
  const shim = ensureElectronNodeShim(hostProcess.execPath, npmDir)!;
  const npxCjs = path.join(shim, 'npx.cjs');
  const npmCjs = path.join(shim, 'npm.cjs');

  expect(fs.readFileSync(path.join(shim, 'npx.cmd'), 'utf8')).toContain('"%~dp0npx.cjs" %*');
  expect(fs.readFileSync(path.join(shim, 'npx'), 'utf8')).toContain('"$SCRIPT_DIR/npx.cjs" "$@"');
  expect(fs.readFileSync(path.join(shim, 'npm.cmd'), 'utf8')).toContain('"%~dp0npm.cjs" %*');
  expect(fs.readFileSync(path.join(shim, 'npm'), 'utf8')).toContain('"$SCRIPT_DIR/npm.cjs" "$@"');

  for (const cjs of [npxCjs, npmCjs]) {
    const source = fs.readFileSync(cjs, 'utf8');
    expect(source).toMatch(/^require\(".*windows-hide\.cjs"\);\nprocess\.argv\[1\] = "/);
    expect(source).not.toContain('firstOperand');
    expect(source).not.toContain('packages');
    expect(() => execFileSync(hostProcess.execPath, ['--check', cjs], {
      env: { ...hostProcess.env, NODE_OPTIONS: '' }, stdio: 'pipe',
    })).not.toThrow();
  }

  function invoke(cjs: string, cli: string, args: string[]) {
    const output = execFileSync(hostProcess.execPath, [cjs, ...args], {
      env: { ...hostProcess.env, NODE_OPTIONS: '--no-warnings', npm_config_node_options: '--trace-warnings' },
      encoding: 'utf8',
    });
    const result = JSON.parse(output);
    expect(result.argv).toEqual([cli, ...args]);
    expect(result.nodeOptions).toMatch(/^--no-warnings .*windows-hide\.cjs"/);
    expect(result.npmOptions).toMatch(/^--trace-warnings .*windows-hide\.cjs"/);
  }

  for (const pkg of ['@wecom/cli@1.3.4', '@larksuite/cli@1.0.100', 'dingtalk-workspace-cli@1.0.70']) {
    invoke(npxCjs, npx, ['--yes', pkg, 'arg with spaces', '中文']);
  }
  // Ordinary commands and flag-only invocations must be protected too.
  invoke(npxCjs, npx, ['--yes', 'typescript', 'tsc']);
  invoke(npxCjs, npx, ['--version']);
  invoke(npmCjs, npm, ['install', 'typescript']);
});
