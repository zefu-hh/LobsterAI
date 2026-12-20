import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(`../scripts/dsh-patches/${dsh.version}/24-win32-restricted-console-offscreen.cjs`);
const { PATCH_SENTINELS } = require('../scripts/build-dsh-runtime.cjs') as {
  PATCH_SENTINELS: Array<{ patch: string; file: string; expect: string; occurrences?: number }>;
};

const FILE = path.join('node_modules', '@deepseek-ai', 'dsh-win32-process', 'lib', 'index.js');
const PATCH_NAME = '24-win32-restricted-console-offscreen.cjs';

// Two restricted-token startupinfo sites as shipped in the generated bundle.
const FIXTURE = `function spawnPipedProcess(api, options) {
	encodeStartupInfo(startupInfo, {
		cb: 104,
		dwFlags: 257,
		wShowWindow: 0,
		hStdInput: stdIn.read
	});
	createRestrictedProcess(api, options, commandLine, 0, startupInfo, processInfo);
}
function spawnJobProcess(api, options) {
	encodeStartupInfo(startupInfo, {
		cb: 104,
		dwFlags: 257,
		wShowWindow: 0,
		hStdInput: stdio.stdin
	});
	createRestrictedProcess(api, options, commandLine, 4, startupInfo, processInfo);
}
`;

describe('DSH win32 restricted-token console hiding', () => {
  let root: string;
  let result: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-win32-restricted-console-'));
    fs.mkdirSync(path.dirname(path.join(root, FILE)), { recursive: true });
    fs.writeFileSync(path.join(root, FILE), FIXTURE);
    result = patch.apply(root);
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test('adds off-screen STARTUPINFO position to both restricted-token sites', () => {
    const code = fs.readFileSync(path.join(root, FILE), 'utf8');
    expect(code.split('dwFlags: 261,').length - 1).toBe(2);
    expect(code.split('wShowWindow: 0, dwX: 4294937296, dwY: 4294937296,').length - 1).toBe(2);
    expect(result).toContain('2 spawn sites');
    // The safety-critical part: creation flags and the restricted token are untouched.
    expect(code).toContain('commandLine, 0, startupInfo, processInfo)');
    expect(code).toContain('commandLine, 4, startupInfo, processInfo)');
    expect(code).not.toContain('0x08000000');
    expect(code).not.toContain('CREATE_NO_WINDOW');
  });

  test('is idempotent and rejects a partially patched tree', () => {
    expect(patch.apply(root)).toBe('already applied');
    const partial = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-win32-restricted-partial-'));
    try {
      fs.mkdirSync(path.dirname(path.join(partial, FILE)), { recursive: true });
      fs.writeFileSync(path.join(partial, FILE), FIXTURE.replace('dwFlags: 257,', 'dwFlags: 261,'));
      expect(() => patch.apply(partial)).toThrow();
    } finally {
      fs.rmSync(partial, { recursive: true, force: true });
    }
  });

  test('has a matching PATCH_SENTINELS entry for every applied edit', () => {
    const sentinels = PATCH_SENTINELS.filter((entry) => entry.patch === PATCH_NAME);
    expect(sentinels.map((entry) => entry.expect)).toEqual(['dwFlags: 261,', 'dwX: 4294937296, dwY: 4294937296,']);
    for (const sentinel of sentinels) {
      expect(sentinel.file).toBe(FILE.split(path.sep).join('/'));
      expect(sentinel.occurrences).toBe(2);
    }
  });
});
