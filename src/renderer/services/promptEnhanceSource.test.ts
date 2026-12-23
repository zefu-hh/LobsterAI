import { describe, expect, test } from 'vitest';

import {
  buildAiReplacedDraft,
  clearPromptDraftAiRanges,
  getUserContentSpans,
  loadPromptDraftAiRanges,
  resolvePromptEnhanceSource,
  savePromptDraftAiRanges,
  updateAiRangesForEdit,
} from './promptEnhanceSource';

describe('promptEnhanceSource', () => {
  test('treats a draft without AI ranges as fully user-authored', () => {
    expect(resolvePromptEnhanceSource('写一份周报', [])).toEqual({
      text: '写一份周报',
      spans: [{ start: 0, end: 5 }],
      hasUserContent: true,
    });
  });

  test('does not send untouched AI output back to the enhancer', () => {
    const result = '## 任务目标\n写周报';
    expect(resolvePromptEnhanceSource(result, [{ start: 0, end: result.length }])).toEqual({
      text: '',
      spans: [],
      hasUserContent: false,
    });
  });

  test('only sends the user-edited portion when AI output is present', () => {
    const base = 'AI 生成的提示词';
    const aiRanges = [{ start: 0, end: base.length }];
    const appended = `${base}\n补充：突出 Q3 数据`;
    const nextRanges = updateAiRangesForEdit(base, appended, aiRanges);

    expect(nextRanges).toEqual([{ start: 0, end: base.length }]);
    const source = resolvePromptEnhanceSource(appended, nextRanges);
    expect(source.text).toBe('补充：突出 Q3 数据');
    expect(source.hasUserContent).toBe(true);
    expect(source.spans).toEqual([{ start: base.length + 1, end: appended.length }]);
  });

  test('tags text inserted into the middle of AI output as user-authored', () => {
    const base = '开头结尾';
    const aiRanges = [{ start: 0, end: base.length }];
    const edited = '开头（补充）结尾';
    const nextRanges = updateAiRangesForEdit(base, edited, aiRanges);

    expect(nextRanges).toEqual([
      { start: 0, end: 2 },
      { start: 6, end: 8 },
    ]);
    expect(getUserContentSpans(edited, nextRanges)).toEqual([{ start: 2, end: 6 }]);
    expect(resolvePromptEnhanceSource(edited, nextRanges).text).toBe('（补充）');
  });

  test('a full replacement of AI output becomes user-authored', () => {
    const base = 'AI 生成的提示词';
    const edited = '请重新写一份周报';
    expect(updateAiRangesForEdit(base, edited, [{ start: 0, end: base.length }])).toEqual([]);
    expect(resolvePromptEnhanceSource(edited, []).text).toBe(edited);
  });

  test('replaces only user spans and marks the enhancer output as AI-owned', () => {
    const base = '用户原始需求\n\nAI 生成的背景';
    const aiRanges = [{ start: 8, end: base.length }];
    const result = buildAiReplacedDraft(base, aiRanges, '优化后的用户需求');

    expect(result.text).toBe('优化后的用户需求\n\nAI 生成的背景');
    expect(result.aiRanges).toEqual([
      { start: 0, end: 8 },
      { start: 10, end: result.text.length },
    ]);
    expect(resolvePromptEnhanceSource(result.text, result.aiRanges).hasUserContent).toBe(false);
  });

  test('replaces the whole draft when it contains no AI text', () => {
    expect(buildAiReplacedDraft('写周报', [], '优化后的周报提示词')).toEqual({
      text: '优化后的周报提示词',
      aiRanges: [{ start: 0, end: 9 }],
    });
  });

  test('clears user spans during streaming while preserving AI content', () => {
    const base = '用户输入\nAI 内容';
    const aiRanges = [{ start: 5, end: base.length }];
    const streamed = buildAiReplacedDraft(base, aiRanges, '');
    expect(streamed.text).toBe('\nAI 内容');
    expect(streamed.aiRanges).toEqual([{ start: 1, end: streamed.text.length }]);
  });

  test('keeps provenance per draft while the composer remounts', () => {
    clearPromptDraftAiRanges('draft-a');
    savePromptDraftAiRanges('draft-a', 'AI 文本', [{ start: 0, end: 5 }]);
    expect(loadPromptDraftAiRanges('draft-a', 'AI 文本')).toEqual([{ start: 0, end: 5 }]);
    expect(loadPromptDraftAiRanges('draft-a', 'changed')).toEqual([]);
    expect(loadPromptDraftAiRanges('draft-b', 'AI 文本')).toEqual([]);
    clearPromptDraftAiRanges('draft-a');
    expect(loadPromptDraftAiRanges('draft-a', 'AI 文本')).toEqual([]);
  });
});
