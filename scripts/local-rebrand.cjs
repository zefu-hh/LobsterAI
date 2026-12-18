// One-shot rebrand helper: rewrites the product name only inside quoted
// user-facing strings, leaving identifiers, protocols and paths untouched.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'src');
const SKIP = /(\.test\.|\.spec\.)/;
const PROTECTED = /(lobsterai|LobsterAI[A-Za-z_]|LobsterAI-|LOBSTERAI)/;

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (/\.(ts|tsx)$/.test(entry.name) && !SKIP.test(entry.name) && !/i18n\.ts$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

const changed = [];
for (const file of walk(ROOT)) {
  const source = fs.readFileSync(file, 'utf8');
  const next = source.replace(/(['"`])((?:[^'"`\n\\]|\\.)*?)\bLobsterAI\b((?:[^'"`\n\\]|\\.)*?)\1/g, (match, quote, before, after) => {
    if (PROTECTED.test(before) || PROTECTED.test(after)) return match;
    return `${quote}${before}LuxAI${after}${quote}`;
  });
  if (next !== source) {
    fs.writeFileSync(file, next);
    changed.push(path.relative(path.join(__dirname), file));
  }
}

console.log(`rebranded ${changed.length} files`);
console.log(changed.join('\n'));
