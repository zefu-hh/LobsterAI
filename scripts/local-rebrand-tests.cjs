// Rebrand helper for test files: rewrites the product name only inside quoted
// strings that describe user-visible text, and the userData directory name.
// Identifiers, protocol names and already-renamed technical ids stay intact.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'src');
const PROTECTED = /(lobsterai|LobsterAI[A-Za-z_]|LobsterAI-|LOBSTERAI|LobsterAIPlan)/;

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (/\.test\.ts$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

let changed = 0;
let occurrences = 0;
for (const file of walk(ROOT)) {
  const source = fs.readFileSync(file, 'utf8');
  const next = source.replace(/(['"`])((?:[^'"`\n\\]|\\.)*?)\bLobsterAI\b((?:[^'"`\n\\]|\\.)*?)\1/g, (match, quote, before, after) => {
    if (PROTECTED.test(before) || PROTECTED.test(after)) return match;
    occurrences += 1;
    return `${quote}${before}LuxAI${after}${quote}`;
  });
  if (next !== source) {
    fs.writeFileSync(file, next);
    changed += 1;
  }
}
console.log(`updated ${occurrences} brand assertions across ${changed} test files`);
