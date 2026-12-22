import { pathToFileURL } from 'node:url';
import path from 'node:path';

import { beforeAll, describe, expect, test } from 'vitest';

let helpers: typeof import('../dsh-bundles/lobsterai-host/plugins/compaction-slim-helpers.mjs');

beforeAll(async () => {
  helpers = await import(pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/compaction-slim-helpers.mjs')).href);
});

const textBlocks = (blocks: Array<Record<string, unknown>>) => blocks
  .filter(block => block.type === 'text')
  .map(block => String(block.text))
  .join('');

describe('compaction slim helpers: options and candidate selection', () => {
  test('resolves defaults and clamps overrides', () => {
    expect(helpers.resolveSlimOptions()).toEqual({
      pressureRatio: 0.7,
      keepRecentNodes: 8,
      textChars: 2400,
      headChars: 1200,
      tailChars: 300,
      maxCandidates: 24,
    });
    const custom = helpers.resolveSlimOptions({
      pressureRatio: 4,
      keepRecentNodes: -3,
      textChars: 400,
      headChars: 500,
      tailChars: 300,
      maxCandidates: 0,
    });
    expect(custom.pressureRatio).toBe(1);
    expect(custom.keepRecentNodes).toBe(0);
    expect(custom.textChars).toBe(400);
    expect(custom.headChars + custom.tailChars).toBeLessThanOrEqual(custom.textChars - 1);
    expect(custom.maxCandidates).toBe(1);
    expect(helpers.resolveSlimOptions({ textChars: 10 }).textChars).toBe(200);
  });

  test('measures text code points and media blocks', () => {
    expect(helpers.measureToolResultContent([
      { type: 'text', text: 'a😀b' },
      { type: 'image', source: {} },
      { type: 'text', text: '你' },
    ])).toEqual({ textChars: 4, mediaBlocks: 1 });
    expect(helpers.measureToolResultContent('not an array')).toEqual({ textChars: 0, mediaBlocks: 0 });
  });

  test('selects only older tool results over the text budget or with media', () => {
    const entries = [
      { seq: 1, kind: 'system', textChars: 0, mediaBlocks: 0 },
      { seq: 2, kind: 'tool-result', textChars: 3000, mediaBlocks: 0 }, // candidate trim
      { seq: 3, kind: 'other', textChars: 9999, mediaBlocks: 5 },
      { seq: 4, kind: 'tool-result', textChars: 300, mediaBlocks: 1 }, // candidate media only
      { seq: 5, kind: 'tool-result', textChars: 300, mediaBlocks: 0 }, // too small
      { seq: 6, kind: 'tool-result', textChars: 2500, mediaBlocks: 0 }, // inside recent window
      { seq: 7, kind: 'other' },
    ];
    const candidates = helpers.selectSlimCandidates(entries, { keepRecentNodes: 3, textChars: 2400 });
    // keepRecentNodes 3 keeps entries index 4..6 (seq 5, 6, 7); only index 1 and 3 qualify.
    expect(candidates).toEqual([
      { seq: 2, trimText: true, stripMedia: false },
      { seq: 4, trimText: false, stripMedia: true },
    ]);

    expect(helpers.selectSlimCandidates(entries, { keepRecentNodes: 3, textChars: 2400, maxCandidates: 1 }))
      .toHaveLength(1);
    expect(helpers.selectSlimCandidates([], {})).toEqual([]);
    expect(helpers.selectSlimCandidates(null, {})).toEqual([]);
  });
});

describe('compaction slim helpers: content rewrite', () => {
  test('trims long text to head + marker + tail with exact counts', () => {
    const content = [{ type: 'text', text: 'a'.repeat(5000) }];
    const rewritten = helpers.rewriteToolResultContent(content, { trimText: true, stripMedia: false }, {
      textChars: 200,
      headChars: 50,
      tailChars: 20,
    });
    expect(rewritten).not.toBeNull();
    const joined = textBlocks(rewritten!);
    expect(joined.startsWith('a'.repeat(50))).toBe(true);
    expect(joined.endsWith('a'.repeat(20))).toBe(true);
    expect(joined).toContain('4930 chars of older tool output omitted');
    expect(joined.length).toBeLessThan(5000);
    // Original content is untouched; short text is left alone.
    expect(content[0].text).toHaveLength(5000);
    expect(helpers.rewriteToolResultContent([{ type: 'text', text: 'short' }], { trimText: true, stripMedia: false }, {
      textChars: 200,
    })).toBeNull();
  });

  test('counts code points safely for CJK and surrogate pairs', () => {
    const cjk = helpers.rewriteToolResultContent([{ type: 'text', text: '你'.repeat(300) }], { trimText: true, stripMedia: false }, {
      textChars: 200,
      headChars: 100,
      tailChars: 50,
    });
    const cjkText = textBlocks(cjk!);
    expect(cjkText.startsWith('你'.repeat(100))).toBe(true);
    expect(cjkText.endsWith('你'.repeat(50))).toBe(true);
    expect(cjkText).toContain('150 chars of older tool output omitted');

    const emoji = helpers.rewriteToolResultContent([{ type: 'text', text: '😀'.repeat(300) }], { trimText: true, stripMedia: false }, {
      textChars: 200,
      headChars: 10,
      tailChars: 10,
    });
    const emojiText = textBlocks(emoji!);
    expect(Array.from(emojiText).filter(char => char === '😀')).toHaveLength(20);
    expect(emojiText).toContain('280 chars of older tool output omitted');
  });

  test('replaces older media blocks with text placeholders only when requested', () => {
    const content = [
      { type: 'text', text: 'before' },
      { type: 'image', source: { data: 'xyz' } },
      { type: 'text', text: 'after' },
    ];
    expect(helpers.rewriteToolResultContent(content, { trimText: false, stripMedia: false })).toBeNull();
    const stripped = helpers.rewriteToolResultContent(content, { trimText: false, stripMedia: true });
    expect(stripped).toEqual([
      { type: 'text', text: 'before' },
      { type: 'text', text: '[older image omitted to save context]' },
      { type: 'text', text: 'after' },
    ]);
    expect(textBlocks(stripped!)).toContain('[older image omitted to save context]');
  });

  test('combines media stripping with text trimming and keeps block order', () => {
    const content = [
      { type: 'text', text: 'H'.repeat(120) },
      { type: 'image', source: { data: 'x' } },
      { type: 'text', text: 'M'.repeat(600) },
      { type: 'text', text: 'T'.repeat(120) },
    ];
    const rewritten = helpers.rewriteToolResultContent(content, { trimText: true, stripMedia: true }, {
      textChars: 300,
      headChars: 100,
      tailChars: 50,
    });
    expect(rewritten).not.toBeNull();
    const joined = textBlocks(rewritten!);
    // total = 840, head 100 (H*100), tail 50 (T*50), removed 690.
    expect(joined.startsWith('H'.repeat(100))).toBe(true);
    expect(joined.endsWith('T'.repeat(50))).toBe(true);
    expect(joined).not.toContain('M'.repeat(10));
    expect(joined).toContain('690 chars of older tool output omitted');
    expect(joined).toContain('[older image omitted to save context]');
    expect(rewritten!.some(block => block.type === 'image')).toBe(false);
  });

  test('returns null when the only content is media and trimming was requested without stripping', () => {
    expect(helpers.rewriteToolResultContent([{ type: 'image' }], { trimText: true, stripMedia: false })).toBeNull();
    expect(helpers.rewriteToolResultContent([{ type: 'image' }], { trimText: true, stripMedia: true }))
      .toEqual([{ type: 'text', text: '[older image omitted to save context]' }]);
    expect(helpers.rewriteToolResultContent([{ type: 'text', text: '' }], { trimText: true, stripMedia: false })).toBeNull();
  });
});
