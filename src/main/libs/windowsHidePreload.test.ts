import { expect, test } from 'vitest';

import { appendNodeOptions, windowsHidePreloadArg } from './windowsHidePreload';

test('quotes the Windows hide preload path with forward slashes', () => {
  expect(windowsHidePreloadArg('C:\\Users\\a b\\resources\\connector-cli\\windows-hide.cjs'))
    .toBe('--require="C:/Users/a b/resources/connector-cli/windows-hide.cjs"');
});

test('appends the preload while preserving existing NODE_OPTIONS', () => {
  expect(appendNodeOptions(undefined, '--require="C:/x/windows-hide.cjs"'))
    .toBe('--require="C:/x/windows-hide.cjs"');
  expect(appendNodeOptions('  --max-old-space-size=4096  ', '--require="C:/x/windows-hide.cjs"'))
    .toBe('--max-old-space-size=4096 --require="C:/x/windows-hide.cjs"');
});

test('does not duplicate an already present preload', () => {
  const option = '--require="C:/x/windows-hide.cjs"';
  expect(appendNodeOptions(`--no-warnings ${option}`, option)).toBe(`--no-warnings ${option}`);
});
