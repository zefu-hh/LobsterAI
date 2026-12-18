// Removes named import specifiers that no longer have any use in the file.
// Handles both single-line and multi-line `import { ... } from '...'` blocks.
const fs = require('fs');

const FILE = 'src/main/main.ts';
const source = fs.readFileSync(FILE, 'utf8');
const lines = source.split('\n');

// Locate every top-level import statement and its line span.
const imports = [];
for (let i = 0; i < lines.length; i += 1) {
  if (!/^import\b/.test(lines[i])) continue;
  let end = i;
  while (end < lines.length && !/from\s+['"][^'"]+['"];?\s*$/.test(lines[end])) end += 1;
  imports.push({ start: i, end });
  i = end;
}

// Body = everything outside import statements.
const bodyLines = lines.slice();
for (const { start, end } of imports) {
  for (let i = start; i <= end; i += 1) bodyLines[i] = '';
}
const body = bodyLines.join('\n');
const isUsed = name => new RegExp(`\\b${name}\\b`).test(body);

let removed = 0;
// Walk backwards so earlier line indexes stay valid.
for (let idx = imports.length - 1; idx >= 0; idx -= 1) {
  const { start, end } = imports[idx];
  const block = lines.slice(start, end + 1).join('\n');
  if (!block.includes('{')) continue;
  const open = block.indexOf('{');
  const close = block.lastIndexOf('}');
  if (open < 0 || close < open) continue;
  const head = block.slice(0, open + 1);
  const inner = block.slice(open + 1, close);
  const tail = block.slice(close);
  const specifiers = inner.split(',').map(part => part.trim()).filter(Boolean);
  const kept = specifiers.filter(spec => {
    const name = spec.replace(/^type\s+/, '').split(/\s+as\s+/).pop().trim();
    return isUsed(name);
  });
  if (kept.length === specifiers.length) continue;
  removed += specifiers.length - kept.length;
  if (kept.length === 0) {
    lines.splice(start, end - start + 1);
    continue;
  }
  // Rebuild as a multi-line block, one specifier per line.
  const indent = /^\s*/.exec(lines[start])[0];
  const rebuilt = [
    `${indent}${head.trim()}`,
    ...kept.map(spec => `${indent}  ${spec},`),
    `${indent}${tail.trim()}`,
  ];
  lines.splice(start, end - start + 1, ...rebuilt);
}

fs.writeFileSync(FILE, lines.join('\n'));
console.log(`removed ${removed} unused import specifiers`);
