const asar = require('@electron/asar');
const bundle = asar.extractFile('release/win-unpacked/resources/app.asar', 'dist-electron/main.js').toString('utf8');

const checks = [
  ['app name luxai', bundle.includes('"luxai"')],
  ['appId com.luxai.app', bundle.includes('com.luxai.app')],
  ['db luxai.sqlite', bundle.includes('luxai.sqlite')],
  ['ark provider id', bundle.includes('volcengine-ark')],
  ['ark image endpoint', bundle.includes('images/generations')],
  ['ark video endpoint', bundle.includes('contents/generations/tasks')],
  ['local model ipc', bundle.includes('media:getLocalModels') && bundle.includes('media:saveLocalModels')],
  ['local ark default model', bundle.includes('doubao-seedream-5-5-260628')],
  ['no server image model list', !bundle.includes('/api/media/images/models')],
  ['no server video model list', !bundle.includes('/api/media/videos/models')],
  ['no server default policy', !bundle.includes('/api/media/default-policy')],
];

let failed = 0;
for (const [label, ok] of checks) {
  if (!ok) failed += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`);
}

const proto = /setAsDefaultProtocolClient\(([^,)]+)/.exec(bundle);
const arg = proto ? proto[1].trim() : '';
console.log('protocol call argument:', arg || 'not found');
const schemeConst = arg ? new RegExp(`${arg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}="([^"]+)"`).exec(bundle) : null;
console.log('scheme value:', schemeConst ? schemeConst[1] : 'not resolved inline');

process.exitCode = failed > 0 ? 1 : 0;
