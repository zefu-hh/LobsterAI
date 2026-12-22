import { pathToFileURL } from 'node:url';
import path from 'node:path';

import { beforeAll, describe, expect, test, vi } from 'vitest';

let helpers: typeof import('../dsh-bundles/lobsterai-host/plugins/tool-output-dedupe-helpers.mjs');
let plugin: { apply(ctx: unknown): void; name: string; inject: string[] };

beforeAll(async () => {
  helpers = await import(pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/tool-output-dedupe-helpers.mjs')).href);
  plugin = await import(pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/tool-output-dedupe.mjs')).href) as typeof plugin;
});

const errorLine = 'Get-Content: 不能在同一命令中指定 "Raw" 和 "TotalCount" 参数。';

describe('tool output dedupe helpers: repeated line folding', () => {
  test('folds a run of three or more consecutive identical non-blank lines', () => {
    const text = `${errorLine}\n`.repeat(32);
    const folded = helpers.foldRepeatedLines(text);
    expect(folded.changed).toBe(true);
    expect(folded.runs).toBe(1);
    expect(folded.linesRemoved).toBe(31);
    const lines = folded.text.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(errorLine);
    expect(lines[1]).toBe('… (identical line repeated 32 times; 31 duplicates omitted)');
  });

  test('leaves short runs, separated duplicates, and blank lines alone', () => {
    const text = [
      'err',
      'err',
      'ok',
      'err',
      'err',
      'err',
      '',
      '',
      '',
      'end',
    ].join('\n');
    const folded = helpers.foldRepeatedLines(text);
    // Only the 3-in-a-row "err" run is folded; the 2-run and blank lines stay.
    expect(folded.changed).toBe(true);
    expect(folded.runs).toBe(1);
    expect(folded.linesRemoved).toBe(2);
    expect(folded.text.split('\n')).toEqual([
      'err',
      'err',
      'ok',
      'err',
      '… (identical line repeated 3 times; 2 duplicates omitted)',
      '',
      '',
      '',
      'end',
    ]);
  });

  test('preserves CRLF line endings and trailing newline presence', () => {
    const crlf = `${errorLine}\r\n`.repeat(5);
    const foldedCrlf = helpers.foldRepeatedLines(crlf);
    expect(foldedCrlf.changed).toBe(true);
    expect(foldedCrlf.text.endsWith('\r\n')).toBe(true);
    expect(foldedCrlf.text).toContain('\r\n… (identical line repeated 5 times; 4 duplicates omitted)\r\n');

    const noTrailing = 'same\nsame\nsame';
    const foldedNoTrailing = helpers.foldRepeatedLines(noTrailing);
    expect(foldedNoTrailing.text.endsWith('duplicates omitted)')).toBe(true);
    expect(foldedNoTrailing.text).not.toContain('\n\n…');
  });

  test('honors minRun, maxInputChars, and non-string input', () => {
    const two = 'err\nerr';
    expect(helpers.foldRepeatedLines(two).changed).toBe(false);
    expect(helpers.foldRepeatedLines(two, { minRun: 2 }).text).toContain('repeated 2 times; 1 duplicates omitted');
    const big = 'x'.repeat(30);
    expect(helpers.foldRepeatedLines(big, { maxInputChars: 10 })).toEqual({ text: big, changed: false, runs: 0, linesRemoved: 0 });
    expect(helpers.foldRepeatedLines('')).toEqual({ text: '', changed: false, runs: 0, linesRemoved: 0 });
    expect(helpers.foldRepeatedLines(undefined)).toEqual({ text: '', changed: false, runs: 0, linesRemoved: 0 });
  });

  test('folds only text blocks and leaves other blocks and clean output untouched', () => {
    const content = [
      { type: 'text', text: `[stderr]\n${`${errorLine}\n`.repeat(4)}` },
      { type: 'image', source: { data: 'x' } },
      { type: 'text', text: 'plain line' },
    ];
    const folded = helpers.foldContentBlocks(content);
    expect(folded.changed).toBe(true);
    expect(folded.runs).toBe(1);
    expect(folded.linesRemoved).toBe(3);
    const text = (folded.content as Array<Record<string, unknown>>)[0].text as string;
    expect(text).toContain('[stderr]');
    expect(text).toContain('identical line repeated 4 times; 3 duplicates omitted');
    expect((folded.content as Array<Record<string, unknown>>)[1]).toBe(content[1]);
    expect((folded.content as Array<Record<string, unknown>>)[2]).toBe(content[2]);

    const clean = [{ type: 'text', text: 'one\ntwo' }];
    const untouched = helpers.foldContentBlocks(clean);
    expect(untouched.changed).toBe(false);
    expect(untouched.content).toBe(clean);
  });

  test('applies only to shell execution and job output tools', () => {
    for (const tool of ['bash', 'pwsh', 'shell', 'exec', 'terminal_exec', 'job_output']) {
      expect(helpers.shouldFoldToolOutput(tool)).toBe(true);
    }
    for (const tool of ['read', 'read_image', 'grep', 'glob', 'edit', 'write', 'lobster_verify', 'mcp__x', '', undefined]) {
      expect(helpers.shouldFoldToolOutput(tool)).toBe(false);
    }
  });
});

describe('tool output dedupe plugin post-execute wrapper', () => {
  function setup() {
    let handler: ((exec: any, result: any, next: () => Promise<any>) => Promise<any>) | null = null;
    const ctx = {
      on(name: string, fn: (exec: any, result: any, next: () => Promise<any>) => Promise<any>) {
        if (name === 'tools/post-execute') handler = fn;
      },
    };
    plugin.apply(ctx);
    expect(handler).not.toBeNull();
    return handler!;
  }

  test('folds repeated lines in a pwsh result and preserves the decision', async () => {
    const handler = setup();
    const result = { isError: false, content: [{ type: 'text', text: `${errorLine}\n`.repeat(6) }] };
    const downstream = { kind: 'accept', additionalContexts: [{ id: 'ctx-1' }] };
    const decision = await handler({ name: 'pwsh' }, result, async () => downstream);
    expect(decision.kind).toBe('accept');
    expect(decision.additionalContexts).toEqual(downstream.additionalContexts);
    expect(decision.content).toHaveLength(1);
    expect(decision.content[0].text).toContain('identical line repeated 6 times; 5 duplicates omitted');
    // Original result stays untouched.
    expect(result.content[0].text).not.toContain('identical line repeated');
    expect(result.content[0].text.split('\n')).toHaveLength(7);
  });

  test('does not touch non-shell tool results', async () => {
    const handler = setup();
    const result = { isError: false, content: [{ type: 'text', text: `${errorLine}\n`.repeat(6) }] };
    const decision = await handler({ name: 'read' }, result, async () => ({ kind: 'accept' }));
    expect(decision).toEqual({ kind: 'accept' });
  });

  test('respects a downstream content replacement, skips block and value decisions', async () => {
    const handler = setup();
    const replaced = { kind: 'accept', content: [{ type: 'text', text: 'a\na\na' }] };
    const fromReplaced = await handler({ name: 'bash' }, { isError: false, content: [] }, async () => replaced);
    expect(fromReplaced.content[0].text).toContain('identical line repeated 3 times; 2 duplicates omitted');

    const block = { kind: 'block', feedback: [{ type: 'text', text: 'a\na\na' }] };
    expect(await handler({ name: 'bash' }, { isError: false, content: [] }, async () => block)).toBe(block);

    const withValue = { kind: 'accept', value: { output: 'a\na\na' } };
    expect(await handler({ name: 'bash' }, { isError: false, content: [] }, async () => withValue)).toBe(withValue);
  });

  test('returns the original decision when nothing repeats or output is malformed', async () => {
    const handler = setup();
    const plain = { kind: 'accept' };
    expect(await handler({ name: 'pwsh' }, { isError: false, content: [{ type: 'text', text: 'ok\n' }] }, async () => plain)).toBe(plain);
    expect(await handler({ name: 'pwsh' }, { isError: false, content: 'not-an-array' }, async () => plain)).toBe(plain);
    expect(await handler({ name: 'pwsh' }, null, async () => plain)).toBe(plain);
  });
});
