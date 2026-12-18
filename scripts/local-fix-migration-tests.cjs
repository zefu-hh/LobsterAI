// The archive root is APP_NAME (`luxai`), so every path that points inside an
// extracted archive must use `luxai`. Fixture source/target directories are
// arbitrary temp names and are left alone.
const fs = require('fs');

const FILE = 'src/main/libs/dataMigration/dataMigrationService.test.ts';
let source = fs.readFileSync(FILE, 'utf8');

// path.join(extractRoot | extract1..4 | extractedSeed | extractedCheck, 'LuxAI', ...)
source = source.replace(/path\.join\((extract[A-Za-z0-9]*), 'LuxAI'/g, "path.join($1, 'luxai'");

fs.writeFileSync(FILE, source);
const remaining = (source.match(/'LuxAI'/g) || []).length;
console.log(`remaining 'LuxAI' literals (fixture dirs): ${remaining}`);
