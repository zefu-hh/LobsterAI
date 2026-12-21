import { expect, test } from 'vitest';

import { resolveSelectedTextAnnotationOffsets } from './selectedTextAnnotations';

test('keeps stored offsets for selections crossing rendered block boundaries', () => {
  expect(resolveSelectedTextAnnotationOffsets({
    text: '前言abcdef结尾',
    snippetText: 'abc\n\ndef',
    startOffset: 2,
    endOffset: 8,
  })).toEqual({ start: 2, end: 8 });
});

test('falls back to a whitespace-insensitive search when offsets are missing', () => {
  const text = '开头 第一段 第二段 结尾';
  expect(resolveSelectedTextAnnotationOffsets({
    text,
    snippetText: '第一段\n第二段',
  })).toEqual({
    start: text.indexOf('第一段'),
    end: text.indexOf('第二段') + '第二段'.length,
  });
});

test('falls back to search when stale offsets no longer match the snippet', () => {
  const text = 'old text then selected words';
  expect(resolveSelectedTextAnnotationOffsets({
    text,
    snippetText: 'selected words',
    startOffset: 0,
    endOffset: 8,
  })).toEqual({
    start: text.indexOf('selected words'),
    end: text.indexOf('selected words') + 'selected words'.length,
  });
});

test('returns null when the snippet cannot be found', () => {
  expect(resolveSelectedTextAnnotationOffsets({
    text: 'unrelated content',
    snippetText: 'missing excerpt',
    startOffset: 0,
    endOffset: 5,
  })).toBeNull();
});
