// Rewrites fixture userData paths in tests from the old brand directory to the
// new one, plus the two remaining prompt strings the model sees.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'src');

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (/\.test\.ts$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

const REPLACEMENTS = [
  // userData directories inside fixture paths
  [/Application Support\/LobsterAI\//g, 'Application Support/luxai/'],
  [/Application Support\\LobsterAI\\/g, 'Application Support\\luxai\\'],
  [/'Roaming', 'LobsterAI'/g, "'Roaming', 'luxai'"],
  [/\/AppData\/Roaming\/LobsterAI/g, '/AppData/Roaming/luxai'],
  [/\/AppData\/Local\/LobsterAI/g, '/AppData/Local/luxai'],
  // model-facing prompt text
  [/use the selected LobsterAI image tool/g, 'use the selected LuxAI image tool'],
];

let changed = 0;
for (const file of walk(ROOT)) {
  const source = fs.readFileSync(file, 'utf8');
  let next = source;
  for (const [pattern, replacement] of REPLACEMENTS) next = next.replace(pattern, replacement);
  if (next !== source) {
    fs.writeFileSync(file, next);
    changed += 1;
  }
}
console.log(`updated fixture paths in ${changed} test files`);
