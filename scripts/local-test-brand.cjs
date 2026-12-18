// Runs brand-related test files in batches, resolving the vitest binary
// directly so no shell quoting or argument-length limit interferes.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const VITEST = path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (/\.test\.ts$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

const files = walk(path.join(ROOT, 'src'))
  .filter(file => /LobsterAI|luxai|LuxAI/.test(fs.readFileSync(file, 'utf8')));

const BATCH = 10;
let failedBatches = 0;
const failedFiles = [];
for (let i = 0; i < files.length; i += BATCH) {
  const batch = files.slice(i, i + BATCH);
  try {
    execFileSync(process.execPath, [VITEST, 'run', ...batch], {
      cwd: ROOT,
      stdio: 'pipe',
      env: { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true' },
    });
  } catch (error) {
    failedBatches += 1;
    failedFiles.push(...batch);
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    const lines = output.split(/\r?\n/).filter(line => /FAIL |AssertionError|Tests\s+\d/.test(line));
    console.log(`--- failed batch ${i / BATCH + 1} ---`);
    console.log(lines.slice(0, 20).join('\n'));
  }
}

console.log(`\ntotal files=${files.length} failedBatches=${failedBatches}`);
if (failedFiles.length) console.log('files in failed batches:\n' + failedFiles.join('\n'));
