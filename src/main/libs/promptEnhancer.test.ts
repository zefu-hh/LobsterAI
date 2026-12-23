import { describe, expect, test, vi } from 'vitest';

import {
  PromptEnhanceDepth,
  PromptEnhanceOutputLanguage,
  PromptEnhanceSearchMode,
  PromptEnhanceTemplateId,
} from '../../shared/promptEnhance/config';
import {
  PromptEnhanceErrorCode,
  PromptEnhanceStage,
  PromptEnhanceWarning,
} from '../../shared/promptEnhance/constants';
import type { PromptEnhanceEvent, PromptEnhanceRequest } from '../../shared/promptEnhance/prompt';
import { OpenClawApi } from '../../shared/providers';
import { type OneShotTarget,OneShotTargetError } from './oneShotModelClient';
import { enhancePrompt } from './promptEnhancer';

const target: OneShotTarget = {
  api: OpenClawApi.OpenAICompletions,
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'test-key',
  model: 'test-model',
  providerName: 'openai',
};

function createSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function textToSse(text: string, split = 2): string[] {
  const size = Math.max(1, Math.ceil(text.length / split));
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    const piece = text.slice(i, i + size);
    parts.push(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
  }
  parts.push('data: [DONE]\n\n');
  return parts;
}

const analysisJson = JSON.stringify({
  intent: '做一份面向管理层的季度复盘演示',
  taskType: 'slide',
  deliverable: '10 页 PPT',
  audience: '管理层',
  assumptions: ['控制在 10 页以内'],
  missing: ['预算数据'],
  needsSearch: true,
  searchQueries: ['2026 Q4 行业趋势'],
});

const baseRequest: PromptEnhanceRequest = {
  requestId: 'req-1',
  text: '帮我做个季度复盘汇报',
  context: { workingDirectory: 'E:\\work\\reports' },
};

function createFetchMock(options: { analysis?: string | Error; synthesis?: string | Error; hangWriting?: boolean } = {}) {
  const calls: Array<{ url: string; body: string }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    calls.push({ url: String(input), body });
    const isAnalysis = body.includes('intent analyst');
    if (isAnalysis) {
      if (options.analysis instanceof Error) throw options.analysis;
      return createSseResponse(textToSse(options.analysis ?? analysisJson, 1));
    }
    if (options.hangWriting) {
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const abort = () => {
          const error = new Error('Aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
      });
    }
    if (options.synthesis instanceof Error) throw options.synthesis;
    return createSseResponse(textToSse(options.synthesis ?? '## 任务目标\n\n完成季度复盘 PPT', 3));
  });
  return { fetchMock: fetchMock as unknown as typeof fetch, calls };
}

describe('enhancePrompt', () => {
  test('rejects empty input before resolving a model', async () => {
    const resolveModel = vi.fn();
    const result = await enhancePrompt({ requestId: 'r', text: '   ' }, { resolveModel });
    expect(result).toEqual({
      success: false,
      errorCode: PromptEnhanceErrorCode.EmptyInput,
      error: 'Please enter a prompt to enhance first.',
    });
    expect(resolveModel).not.toHaveBeenCalled();
  });

  test('maps missing and unsupported models to dedicated error codes', async () => {
    const noModel = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ error: OneShotTargetError.NoModel, detail: 'No API key' }),
    });
    expect(noModel).toMatchObject({
      success: false,
      errorCode: PromptEnhanceErrorCode.NoModel,
      error: 'No API key',
    });

    const unsupported = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ error: OneShotTargetError.UnsupportedModel, detail: 'responses' }),
    });
    expect(unsupported).toMatchObject({
      success: false,
      errorCode: PromptEnhanceErrorCode.UnsupportedModel,
    });
  });

  test('searches when the analysis asks for it and streams the assembled prompt', async () => {
    const { fetchMock, calls } = createFetchMock();
    const search = vi.fn(async () => [
      { title: '行业趋势', url: 'https://example.com/trend', snippet: '增长 12%' },
      { title: '重复来源', url: 'https://example.com/trend', snippet: '重复' },
    ]);
    const events: PromptEnhanceEvent[] = [];

    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search,
      now: () => new Date(2026, 11, 23),
      onEvent: event => events.push(event),
    });

    expect(search).toHaveBeenCalledWith('2026 Q4 行业趋势', expect.any(Number), expect.any(AbortSignal));
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toContain('帮我做个季度复盘汇报');
    expect(calls[1].body).toContain('2026-12-23');
    expect(calls[1].body).toContain('https://example.com/trend');
    expect(calls[1].body).toContain('工作目录：reports');
    expect(result).toMatchObject({
      success: true,
      prompt: '## 任务目标\n\n完成季度复盘 PPT',
      searched: true,
      warnings: [],
    });
    if (result.success) {
      expect(result.sources).toEqual([
        { title: '行业趋势', url: 'https://example.com/trend', snippet: '增长 12%' },
      ]);
      expect(result.analysis.intent).toBe('做一份面向管理层的季度复盘演示');
    }

    const stages = events.map(event => event.stage);
    expect(stages).toContain(PromptEnhanceStage.Analyzing);
    expect(stages).toContain(PromptEnhanceStage.Searching);
    expect(events.some(event => event.stage === PromptEnhanceStage.Searching && event.analysis)).toBe(true);
    expect(events.some(event => event.stage === PromptEnhanceStage.Writing && event.sources?.length === 1)).toBe(true);
    expect(events.filter(event => event.delta).length).toBeGreaterThan(1);
    expect(events.every(event => event.requestId === 'req-1')).toBe(true);
  });

  test('drops search queries that merely echo the user sentence', async () => {
    const echoAnalysis = JSON.stringify({
      intent: '写一份年终总结',
      taskType: 'writing',
      deliverable: '总结文档',
      audience: '',
      assumptions: [],
      missing: [],
      needsSearch: true,
      searchQueries: ['帮我做个季度复盘汇报'],
    });
    const { fetchMock } = createFetchMock({ analysis: echoAnalysis });
    const search = vi.fn();
    const events: PromptEnhanceEvent[] = [];

    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search,
      onEvent: event => events.push(event),
    });

    expect(search).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: true, searched: false });
    expect(events.some(event => event.stage === PromptEnhanceStage.Searching)).toBe(false);
  });

  test('falls back to a keyword query when only the echo query was returned for a live-info request', async () => {
    const liveRequest: PromptEnhanceRequest = { requestId: 'live-1', text: '帮我看看现在黄金价格' };
    const echoAnalysis = JSON.stringify({
      intent: '查询当前黄金价格',
      taskType: 'research',
      deliverable: '当前金价',
      audience: '',
      assumptions: [],
      missing: [],
      needsSearch: true,
      searchQueries: ['帮我看看现在黄金价格'],
    });
    const { fetchMock } = createFetchMock({ analysis: echoAnalysis });
    const search = vi.fn(async () => [
      { title: '金价行情', url: 'https://example.com/gold', snippet: '今日金价 680 元/克' },
    ]);

    const result = await enhancePrompt(liveRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search,
    });

    expect(search).toHaveBeenCalledWith('看看现在黄金价格', expect.any(Number), expect.any(AbortSignal));
    expect(result).toMatchObject({ success: true, searched: true });
  });

  test('runs the keyword fallback search when analysis fails on a live-info request', async () => {
    const liveRequest: PromptEnhanceRequest = { requestId: 'live-2', text: '帮我看看现在黄金价格' };
    const { fetchMock } = createFetchMock({ analysis: 'plain text instead of JSON' });
    const search = vi.fn(async () => [
      { title: '金价行情', url: 'https://example.com/gold', snippet: '今日金价 680 元/克' },
    ]);

    const result = await enhancePrompt(liveRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search,
    });

    expect(search).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      success: true,
      searched: true,
      warnings: [PromptEnhanceWarning.AnalysisFallback],
    });
  });

  test('skips search when the request depends only on the user text', async () => {
    const analysis = JSON.stringify({
      intent: '润色一封邮件',
      taskType: 'writing',
      deliverable: '邮件正文',
      audience: '客户',
      assumptions: [],
      missing: [],
      needsSearch: false,
      searchQueries: [],
    });
    const { fetchMock, calls } = createFetchMock({ analysis });
    const search = vi.fn();

    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search,
    });

    expect(search).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
    expect(result).toMatchObject({ success: true, searched: false, sources: [] });
    if (result.success) {
      expect(result.warnings).toEqual([]);
    }
  });

  test('falls back to rule-based analysis when the model returns non-JSON output', async () => {
    const { fetchMock } = createFetchMock({ analysis: 'I think the user wants a report.' });
    const search = vi.fn();
    const events: PromptEnhanceEvent[] = [];

    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search,
      onEvent: event => events.push(event),
    });

    expect(search).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: true, warnings: [PromptEnhanceWarning.AnalysisFallback] });
    expect(events.some(event => event.stage === PromptEnhanceStage.Searching)).toBe(false);
  });

  test('continues without research when web search fails', async () => {
    const { fetchMock, calls } = createFetchMock();
    const search = vi.fn(async () => {
      throw new Error('Search engine unavailable');
    });

    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search,
    });

    expect(result).toMatchObject({
      success: true,
      searched: false,
      sources: [],
      warnings: [PromptEnhanceWarning.SearchFailed],
    });
    expect(calls[1].body).toContain('未获取到可用结果');
  });

  test('warns when the search dependency is not wired', async () => {
    const { fetchMock } = createFetchMock();
    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
    });
    expect(result).toMatchObject({
      success: true,
      warnings: [PromptEnhanceWarning.SearchUnavailable],
    });
  });

  test('returns timeout when prompt writing exceeds its budget', async () => {
    const { fetchMock } = createFetchMock({ hangWriting: true });
    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search: vi.fn(async () => []),
      timeouts: { writingMs: 30 },
    });
    expect(result).toMatchObject({
      success: false,
      errorCode: PromptEnhanceErrorCode.Timeout,
    });
  });

  test('returns cancelled when the caller aborts before generation', async () => {
    const controller = new AbortController();
    controller.abort();
    const resolveModel = vi.fn(() => ({ target }));
    const result = await enhancePrompt(baseRequest, {
      resolveModel,
      signal: controller.signal,
    });
    expect(result).toMatchObject({
      success: false,
      errorCode: PromptEnhanceErrorCode.Cancelled,
    });
  });

  test('surfaces upstream HTTP errors from the writing stage', async () => {
    const { fetchMock } = createFetchMock({
      synthesis: new Error('Upstream error: rate limited'),
    });
    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search: vi.fn(async () => []),
    });
    expect(result).toMatchObject({
      success: false,
      errorCode: PromptEnhanceErrorCode.RequestFailed,
    });
    if (!result.success) {
      expect(result.error).toContain('rate limited');
    }
  });

  test('rejects an empty synthesized prompt', async () => {
    const { fetchMock } = createFetchMock({ synthesis: '   ' });
    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search: vi.fn(async () => []),
    });
    expect(result).toMatchObject({
      success: false,
      errorCode: PromptEnhanceErrorCode.RequestFailed,
      error: 'The model returned an empty prompt.',
    });
  });

  test('returns disabled before resolving a model when settings are off', async () => {
    const resolveModel = vi.fn(() => ({ target }));
    const result = await enhancePrompt(baseRequest, {
      resolveModel,
      settings: { enabled: false },
    });
    expect(result).toMatchObject({
      success: false,
      errorCode: PromptEnhanceErrorCode.Disabled,
    });
    expect(resolveModel).not.toHaveBeenCalled();
  });

  test('search mode never skips research even when analysis asks for it', async () => {
    const { fetchMock, calls } = createFetchMock();
    const search = vi.fn(async () => [
      { title: '行业趋势', url: 'https://example.com/trend', snippet: '增长 12%' },
    ]);

    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search,
      settings: { searchMode: PromptEnhanceSearchMode.Never },
    });

    expect(search).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
    expect(result).toMatchObject({ success: true, searched: false, sources: [] });
    if (result.success) {
      expect(result.analysis.needsSearch).toBe(false);
      expect(result.warnings).toEqual([]);
    }
  });

  test('search mode always forces research with a keyword fallback query', async () => {
    const analysis = JSON.stringify({
      intent: '写一封周报',
      taskType: 'writing',
      deliverable: '周报文档',
      audience: '',
      assumptions: [],
      missing: [],
      needsSearch: false,
      searchQueries: [],
    });
    const { fetchMock } = createFetchMock({ analysis });
    const search = vi.fn(async () => [
      { title: '周报模板', url: 'https://example.com/template', snippet: '示例' },
    ]);

    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: fetchMock,
      search,
      settings: { searchMode: PromptEnhanceSearchMode.Always },
    });

    expect(search).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: true, searched: true });
  });

  test('applies template, depth, custom instructions and language override to the synthesis call', async () => {
    const analysis = JSON.stringify({
      intent: '按自定义规则改写请求',
      taskType: 'other',
      deliverable: '',
      audience: '',
      assumptions: [],
      missing: [],
      needsSearch: false,
      searchQueries: [],
    });
    const prefixed = createFetchMock({ analysis });

    const result = await enhancePrompt(baseRequest, {
      resolveModel: () => ({ target }),
      fetch: prefixed.fetchMock,
      search: vi.fn(async () => []),
      settings: {
        template: PromptEnhanceTemplateId.Coding,
        depth: PromptEnhanceDepth.Detailed,
        language: PromptEnhanceOutputLanguage.En,
        customInstructions: '必须包含错误处理与验收标准',
      },
    });

    expect(result).toMatchObject({ success: true });
    expect(prefixed.calls).toHaveLength(2);
    const synthesisBody = prefixed.calls[1].body;
    expect(synthesisBody).toContain('software engineering task');
    expect(synthesisBody).toContain('Be thorough');
    expect(synthesisBody).toContain('必须包含错误处理与验收标准');
    expect(synthesisBody).toContain('Output language: English');
  });
});
