// Reverts rebrand damage on identifiers, i18n keys and protocol headers.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'src');

// Identifier-shaped occurrences that must keep their original spelling.
const REVERTS = [
  [/coworkErrorLuxAI/g, 'coworkErrorLobsterAI'],
  [/LuxAILoginExpired/g, 'LobsterAILoginExpired'],
  [/LuxAIQuotaExhausted/g, 'LobsterAIQuotaExhausted'],
  [/LuxAIPlan/g, 'LobsterAIPlan'],
  [/LogReporterActionPrefix\.LuxAI/g, 'LogReporterActionPrefix.LobsterAI'],
  [/X-LuxAI-/g, 'X-LobsterAI-'],
  [/LuxAI-Scheduler/g, 'LobsterAI-Scheduler'],
  [/LuxAIRequestCapability/g, 'LobsterAIRequestCapability'],
  [/LuxAIRequestOptionsV1/g, 'LobsterAIRequestOptionsV1'],
  [/LuxAIRequestCapabilities/g, 'LobsterAIRequestCapabilities'],
  [/LuxAIServerQuota/g, 'LobsterAIServerQuota'],
  [/LuxAImcp/g, 'LobsterAImcp'],
  [/LuxAIQuota/g, 'LobsterAIQuota'],
  [/LuxAIToken/g, 'LobsterAIToken'],
];

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

let touched = 0;
for (const file of walk(ROOT)) {
  const source = fs.readFileSync(file, 'utf8');
  let next = source;
  for (const [pattern, replacement] of REVERTS) next = next.replace(pattern, replacement);
  if (next !== source) {
    fs.writeFileSync(file, next);
    touched += 1;
  }
}
console.log(`reverted identifiers in ${touched} files`);
