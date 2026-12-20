// Windows child processes are hidden by preloading resources/connector-cli/windows-hide.cjs
// with Node's --require. These pure helpers keep the argument quoted and deduplicated
// when it is appended to an existing NODE_OPTIONS value.

export function windowsHidePreloadArg(shimPath: string): string {
  return `--require="${shimPath.replace(/\\/g, '/')}"`;
}

export function appendNodeOptions(existing: string | undefined, option: string): string {
  const trimmed = existing?.trim();
  if (!trimmed) return option;
  return trimmed.includes(option) ? trimmed : `${trimmed} ${option}`;
}
