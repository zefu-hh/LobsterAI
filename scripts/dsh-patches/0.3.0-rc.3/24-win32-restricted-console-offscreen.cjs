'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Restricted-token children (workspace-write / read-only presets) are created
// by CreateProcessAsUserW with CREATE_SUSPENDED. DSH intentionally keeps the
// default console inheritance on that path: CREATE_NO_WINDOW or
// CREATE_NEW_CONSOLE make a restricted token's console initialization fail with
// STATUS_DLL_INIT_FAILED (dsh-win32-process/src/process.ts:451-456 and
// dsh-sandbox-windows-acl/lib/types-DXWX0PXB.js:1181-1183). Do NOT touch
// creationFlags or the token here.
//
// Both restricted-token STARTUPINFO blocks already set STARTF_USESHOWWINDOW +
// SW_HIDE, but Windows 11 / Windows Terminal does not reliably honour SW_HIDE
// when a fresh console host is created, so a black console window flashes.
// Add a second, independent mechanism that stays entirely inside STARTUPINFO:
// STARTF_USEPOSITION with an off-screen (-32000, -32000) initial position.
// This only moves a window that may be created; it changes neither the token,
// the inherited stdio handles, the console allocation flags, nor the Job.
// Restricted-token DLL initialization therefore follows exactly the same path
// as before and cannot newly fail with STATUS_DLL_INIT_FAILED.
//
//   257 = STARTF_USESTDHANDLES (0x100) | STARTF_USESHOWWINDOW (0x1)
//   261 = 257 | STARTF_USEPOSITION (0x4)
//   4294937296 = 2^32 - 32000, the uint32 encoding koffi expects for -32000
//
// The same shared Job helper is used by the current-token path, which already
// passes CREATE_NO_WINDOW: no window is created there, so the position bits are
// an inert no-op.

const TARGET = ['node_modules', '@deepseek-ai', 'dsh-win32-process', 'lib', 'index.js'];
const EDITS = [
  ['dwFlags: 257,', 'dwFlags: 261,'],
  ['wShowWindow: 0,', 'wShowWindow: 0, dwX: 4294937296, dwY: 4294937296,'],
];
const EXPECTED_SITES = 2;

module.exports = {
  description: 'hide restricted-token Windows Job consoles via an off-screen STARTUPINFO position',
  apply(runtimeRoot) {
    const file = path.join(runtimeRoot, ...TARGET);
    const source = fs.readFileSync(file, 'utf8');
    if (source.includes(EDITS[0][1])) {
      if (!source.includes(EDITS[0][0]) && EDITS.every(([, after]) => source.includes(after))) return 'already applied';
      throw new Error('Ambiguous partially applied STARTUPINFO flags in dsh-win32-process');
    }
    for (const [before] of EDITS) {
      if (source.split(before).length - 1 !== EXPECTED_SITES) {
        throw new Error(`Expected ${EXPECTED_SITES} restricted-token STARTUPINFO sites in dsh-win32-process at ${before}`);
      }
    }
    let patched = source;
    for (const [before, after] of EDITS) patched = patched.split(before).join(after);
    fs.writeFileSync(file, patched);
    return `index.js (${EXPECTED_SITES} spawn sites: STARTF_USEPOSITION off-screen)`;
  },
};
