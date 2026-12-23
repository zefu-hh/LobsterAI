import { describe, expect, test } from 'vitest';

import {
  PromptEnhanceDepth,
  PromptEnhanceTemplateId,
} from './config';
import {
  PROMPT_ENHANCE_LIMITS,
  PromptEnhanceLanguage,
  PromptEnhanceTaskType,
} from './constants';
import {
  buildAnalysisPrompt,
  buildFallbackSearchQuery,
  buildSynthesisPrompt,
  createFallbackAnalysis,
  dedupeSources,
  detectPromptEnhanceLanguage,
  dropEchoSearchQueries,
  formatEnhanceContext,
  formatWebContext,
  normalizeEnhanceContext,
  normalizeEnhancedPrompt,
  normalizeEnhanceInput,
  parseAnalysisOutput,
  resolveEnhanceLanguage,
  sanitizeSearchQueries,
  shouldForceSearch,
} from './prompt';

describe('language detection and input normalization', () => {
  test('detects Chinese vs English and falls back when ambiguous', () => {
    expect(detectPromptEnhanceLanguage('帮我写个周报')).toBe(PromptEnhanceLanguage.Zh);
    expect(detectPromptEnhanceLanguage('Write a weekly report')).toBe(PromptEnhanceLanguage.En);
    expect(detectPromptEnhanceLanguage('12345', PromptEnhanceLanguage.En)).toBe(PromptEnhanceLanguage.En);
    expect(resolveEnhanceLanguage('请优化', PromptEnhanceLanguage.En)).toBe(PromptEnhanceLanguage.Zh);
  });

  test('trims, caps and rejects empty input', () => {
    expect(normalizeEnhanceInput('   ')).toBe('');
    expect(normalizeEnhanceInput('  hello \r\nworld  ')).toBe('hello \nworld');
    const long = '字'.repeat(PROMPT_ENHANCE_LIMITS.MaxInputChars + 50);
    expect(Array.from(normalizeEnhanceInput(long))).toHaveLength(PROMPT_ENHANCE_LIMITS.MaxInputChars);
  });

  test('normalizes environment context to basename and capped lists', () => {
    const context = normalizeEnhanceContext({
      workingDirectory: 'E:\\work\\reports\\2026',
      attachmentNames: ['sales.xlsx', ' brief.pdf ', '', 'sales.xlsx'],
      agentName: '  数据分析助手 ',
    });
    expect(context).toEqual({
      workingDirectory: '2026',
      attachmentNames: ['sales.xlsx', 'brief.pdf'],
      agentName: '数据分析助手',
    });
    expect(formatEnhanceContext({ workingDirectory: '/home/me/project', attachmentNames: ['a.md'] }, PromptEnhanceLanguage.Zh))
      .toBe('工作目录：project；附件：a.md');
  });
});

describe('search query hygiene', () => {
  test('cleans quotes, numbering, duplicates and caps the count', () => {
    const queries = sanitizeSearchQueries([
      '1. "2026 iPhone 价格"',
      '- 2026 iPhone 价格',
      '最新 手机 对比',
      '第四queries',
    ]);
    expect(queries).toEqual(['2026 iPhone 价格', '最新 手机 对比', '第四queries']);
  });

  test('caps query length and handles non-array input', () => {
    expect(sanitizeSearchQueries('not-an-array')).toEqual([]);
    const [query] = sanitizeSearchQueries(['x'.repeat(300)]);
    expect(query.length).toBe(PROMPT_ENHANCE_LIMITS.MaxSearchQueryChars);
  });

  test('forces search only for strong recency cues without a provided URL', () => {
    expect(shouldForceSearch('帮我看看现在黄金价格')).toBe(true);
    expect(shouldForceSearch('最新的 Next.js 版本有什么变化')).toBe(true);
    expect(shouldForceSearch('写一段关于秋天的散文')).toBe(false);
    expect(shouldForceSearch('帮我做个今年的年终总结')).toBe(false);
    expect(shouldForceSearch('总结一下 https://example.com 的最新新闻')).toBe(false);
  });

  test('drops echo queries copied from the user sentence and cleans fallback keywords', () => {
    expect(dropEchoSearchQueries(
      ['帮我做个年终总结，我是做运营的，感觉今年做了挺多事但不知道怎么写', 'AI会议纪要工具推荐 2026'],
      '帮我做个年终总结，我是做运营的，感觉今年做了挺多事但不知道怎么写',
    )).toEqual(['AI会议纪要工具推荐 2026']);
    expect(dropEchoSearchQueries(['2026 行业趋势'], '2026 行业趋势是什么')).toEqual([]);
    expect(buildFallbackSearchQuery('帮我查一下最新的黄金价格，谢谢')).toBe('最新的黄金价格 谢谢');
  });
});

describe('analysis parsing', () => {
  test('parses fenced JSON and coerces field types', () => {
    const raw = '```json\n{\n  "intent": " 做一份季度复盘汇报 ", "taskType": "SLIDE",\n  "assumptions": ["面向管理层", 123, "面向管理层"],\n  "needsSearch": true, "searchQueries": ["Q3 行业 数据"], "deliverable": "PPT", "audience": "", "missing": []\n}\n```';
    const analysis = parseAnalysisOutput(raw);
    expect(analysis).not.toBeNull();
    expect(analysis).toMatchObject({
      intent: '做一份季度复盘汇报',
      taskType: 'slide',
      assumptions: ['面向管理层'],
      needsSearch: true,
      searchQueries: ['Q3 行业 数据'],
      deliverable: 'PPT',
    });
  });

  test('extracts JSON from prose and drops queries when no search is needed', () => {
    const analysis = parseAnalysisOutput('```json\nHere you go: {"intent":"写邮件","taskType":"email","needsSearch":false,"searchQueries":["ignored"]}\n```');
    expect(analysis?.taskType).toBe(PromptEnhanceTaskType.Other);
    expect(analysis?.needsSearch).toBe(false);
    expect(analysis?.searchQueries).toEqual([]);
  });

  test('returns null for unparseable or unrelated output', () => {
    expect(parseAnalysisOutput('not json at all')).toBeNull();
    expect(parseAnalysisOutput('{"foo":"bar"}')).toBeNull();
    expect(parseAnalysisOutput('[]')).toBeNull();
  });

  test('builds a rule-based fallback that searches on live-data cues', () => {
    const fallback = createFallbackAnalysis('请查一下最新的政策变化');
    expect(fallback.needsSearch).toBe(true);
    expect(fallback.searchQueries.length).toBe(1);
    expect(fallback.taskType).toBe(PromptEnhanceTaskType.Other);

    expect(createFallbackAnalysis('帮我润色这句话').needsSearch).toBe(false);
  });
});

describe('source handling', () => {
  test('dedupes by URL, drops invalid schemes, caps and backfills titles', () => {
    const sources = dedupeSources([
      { url: 'https://example.com/a', title: 'A', snippet: 'first' },
      { url: 'https://example.com/a', title: 'A again', snippet: 'second' },
      { url: 'ftp://example.com/b', title: 'invalid' },
      { url: 'https://example.com/c' },
      { url: 'https://example.com/d', title: 'D' },
    ], 3);
    expect(sources).toEqual([
      { title: 'A', url: 'https://example.com/a', snippet: 'first' },
      { title: 'example.com', url: 'https://example.com/c' },
      { title: 'D', url: 'https://example.com/d' },
    ]);
  });

  test('formats web context with and without results', () => {
    const withSources = formatWebContext(
      [{ title: 'T', url: 'https://example.com', snippet: 'S' }],
      true,
      PromptEnhanceLanguage.En,
    );
    expect(withSources).toContain('[1] T');
    expect(withSources).toContain('URL: https://example.com');
    expect(withSources).toContain('Snippet: S');

    expect(formatWebContext([], false, PromptEnhanceLanguage.Zh)).toContain('未进行联网检索');
    expect(formatWebContext([], true, PromptEnhanceLanguage.Zh)).toContain('未获取到可用结果');
  });
});

describe('prompt construction', () => {
  test('analysis prompt carries date, context, language and raw text', () => {
    const prompt = buildAnalysisPrompt({
      text: '帮我做个年度总结',
      language: PromptEnhanceLanguage.Zh,
      now: '2026-12-23',
      contextText: '工作目录：reports',
    });
    expect(prompt.system).toContain('Return ONLY one JSON object');
    expect(prompt.system).toContain('needsSearch');
    expect(prompt.user).toContain('Current date: 2026-12-23');
    expect(prompt.user).toContain('Environment: 工作目录：reports');
    expect(prompt.user).toContain('帮我做个年度总结');
    expect(prompt.user).toContain('Chinese (Simplified)');
  });

  test('synthesis prompt includes raw request, analysis, sources and research date', () => {
    const analysis = parseAnalysisOutput(JSON.stringify({
      intent: '做一份年度复盘',
      taskType: 'slide',
      deliverable: '10 页 PPT',
      audience: '管理层',
      assumptions: ['面向管理层', '不超过 10 页'],
      missing: [],
      needsSearch: true,
      searchQueries: ['2026 行业 趋势'],
    }))!;
    const prompt = buildSynthesisPrompt({
      text: '帮我做个年度总结',
      analysis,
      sources: [{ title: '行业趋势', url: 'https://example.com/trend', snippet: '增长 12%' }],
      searchAttempted: true,
      language: PromptEnhanceLanguage.Zh,
      now: '2026-12-23',
      contextText: '',
    });
    expect(prompt.system).toContain('rough request');
    expect(prompt.system).toContain('补充约定');
    expect(prompt.user).toContain('帮我做个年度总结');
    expect(prompt.user).toContain('"intent": "做一份年度复盘"');
    expect(prompt.user).toContain('https://example.com/trend');
    expect(prompt.user).toContain('Current date: 2026-12-23');
  });

  test('synthesis prompt tells the model to flag missing research when search failed', () => {
    const prompt = buildSynthesisPrompt({
      text: '看看今天天气',
      analysis: createFallbackAnalysis('看看今天天气'),
      sources: [],
      searchAttempted: true,
      language: PromptEnhanceLanguage.Zh,
      now: '2026-12-23',
      contextText: '',
    });
    expect(prompt.user).toContain('未获取到可用结果');
  });

  test('synthesis prompt injects template guidance, depth and custom instructions', () => {
    const analysis = createFallbackAnalysis('帮我写一个登录接口');
    const prompt = buildSynthesisPrompt({
      text: '帮我写一个登录接口',
      analysis,
      sources: [],
      searchAttempted: false,
      language: PromptEnhanceLanguage.Zh,
      now: '2026-12-23',
      contextText: '',
      config: {
        template: PromptEnhanceTemplateId.Coding,
        depth: PromptEnhanceDepth.Detailed,
        customInstructions: '必须包含错误处理与验收标准',
      },
    });
    expect(prompt.system).toContain('software engineering task');
    expect(prompt.system).toContain('Be thorough');
    expect(prompt.system).toContain('必须包含错误处理与验收标准');
    expect(prompt.system).toContain('Additional user instructions');
  });

  test('concise depth asks for a shorter prompt and omitted config stays balanced', () => {
    const analysis = createFallbackAnalysis('写一封邮件');
    const base = {
      text: '写一封邮件',
      analysis,
      sources: [],
      searchAttempted: false,
      language: PromptEnhanceLanguage.Zh,
      now: '2026-12-23',
      contextText: '',
    };
    const concise = buildSynthesisPrompt({
      ...base,
      config: { template: PromptEnhanceTemplateId.Balanced, depth: PromptEnhanceDepth.Concise },
    });
    const balanced = buildSynthesisPrompt(base);
    expect(concise.system).toContain('Stay very lean');
    expect(balanced.system).toContain('Stay lean');
    expect(balanced.system).not.toContain('Template guidance');
  });

  test('normalizes model output: strips fences, leading labels and excess blank lines', () => {
    expect(normalizeEnhancedPrompt('```markdown\n优化后的提示词：\n\n## 任务目标\n\n\n\n写清楚\n```'))
      .toBe('## 任务目标\n\n写清楚');
    expect(normalizeEnhancedPrompt('"A complete prompt"')).toBe('A complete prompt');
    expect(normalizeEnhancedPrompt('   ')).toBe('');
  });
});
