// Loaded on Windows before every npm/npx CLI (see coworkUtil's dispatchers) and
// propagated through NODE_OPTIONS to descendant Node processes. npm launches
// cmd.exe with spawn, and the pinned provider wrappers use spawn or execFileSync.
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const util = require('node:util');

// npm may replace NODE_OPTIONS from its own node-options configuration.
const preload = `--require="${__filename.replace(/\\/g, '/')}"`;
function withPreload(options = '') {
  return options.includes(preload) ? options : [options, preload].filter(Boolean).join(' ');
}
process.env.npm_config_node_options = withPreload(process.env.npm_config_node_options ?? process.env.NODE_OPTIONS);
process.env.NODE_OPTIONS = withPreload(process.env.NODE_OPTIONS);

function hiddenOptions(options) {
  return options !== null && typeof options === 'object'
    ? { ...options, windowsHide: true }
    : { windowsHide: true };
}

// libuv skips CREATE_NO_WINDOW when any stdio fd is inherited. npm uses
// stdio: 'inherit' for every lifecycle shell (npx, run-script, test, install).
// Relay the pipes live so authorization prompts, JSON output and stdin remain
// available while the command runs, without leaving a conhost window visible.
function spawnNpmShell(launch, file, args, options) {
  const child = launch(file, args, { ...options, stdio: 'pipe' });
  const { stdin, stdout, stderr } = child;
  stdin.on('error', error => {
    if (error.code !== 'EPIPE' && error.code !== 'EOF') child.emit('error', error);
  });
  process.stdin.pipe(stdin);
  stdout.pipe(process.stdout, { end: false });
  stderr.pipe(process.stderr, { end: false });
  child.once('close', () => {
    process.stdin.unpipe(stdin);
    stdin.destroy();
  });
  // npm closes or buffers exposed streams. Preserve its inherited-stdio contract.
  child.stdin = child.stdout = child.stderr = null;
  return child;
}

function wrapSpawnLike(launch, relay) {
  return function (file, args, options) {
    if (!Array.isArray(args)) {
      options = args ?? options;
      args = [];
    }
    options = hiddenOptions(options);
    if (relay && options.env?.npm_lifecycle_event &&
        options.stdio === 'inherit' && /(?:^|[\\/])cmd(?:\.exe)?$/i.test(file) &&
        !process.stdin.isTTY && !process.stdout.isTTY && !process.stderr.isTTY) {
      return spawnNpmShell(launch, file, args, options);
    }
    return launch(file, args, options);
  };
}

function wrapExecFile(launch) {
  return function (file, ...rest) {
    let args = [];
    let index = 0;
    if (Array.isArray(rest[0])) {
      args = rest[0];
      index = 1;
    }
    let options;
    if (rest.length > index && typeof rest[index] !== 'function') {
      options = rest[index];
      index += 1;
    }
    return launch(file, args, hiddenOptions(options), ...rest.slice(index));
  };
}

function wrapExec(launch) {
  return function (command, ...rest) {
    let options;
    let tail = rest;
    if (rest.length > 0 && typeof rest[0] !== 'function') {
      options = rest[0];
      tail = rest.slice(1);
    }
    return launch(command, hiddenOptions(options), ...tail);
  };
}

// A replaced exec/execFile must keep util.promisify's { stdout, stderr } result
// and its promise.child property while calling the wrapped function.
function installPromisify(wrapped) {
  const custom = (...args) => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    promise.child = wrapped(...args, (error, stdout, stderr) => {
      if (error !== null) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
    return promise;
  };
  Object.defineProperty(wrapped, util.promisify.custom, {
    value: custom,
    configurable: true,
    writable: true,
    enumerable: false,
  });
  return wrapped;
}

for (const method of ['spawn', 'spawnSync', 'fork']) {
  const launch = childProcess[method];
  if (typeof launch === 'function') {
    childProcess[method] = wrapSpawnLike(launch, method === 'spawn');
  }
}
for (const method of ['execFile', 'execFileSync']) {
  const launch = childProcess[method];
  if (typeof launch === 'function') childProcess[method] = wrapExecFile(launch);
}
for (const method of ['exec', 'execSync']) {
  const launch = childProcess[method];
  if (typeof launch === 'function') childProcess[method] = wrapExec(launch);
}
for (const method of ['exec', 'execFile']) {
  if (typeof childProcess[method] === 'function') {
    childProcess[method] = installPromisify(childProcess[method]);
  }
}

// WeCom imports execFileSync as a named ES module export.
syncBuiltinESMExports();
