import { ipcMain } from 'electron';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  applyPromptEnhanceConfigUpdate,
  normalizePromptEnhanceConfig,
  type PromptEnhanceConfigUpdate,
} from '../../../shared/promptEnhance/config';
import {
  PromptEnhanceErrorCode,
  PromptEnhanceIpcChannel,
  PromptEnhanceStage,
} from '../../../shared/promptEnhance/constants';
import type { PromptEnhanceEvent, PromptEnhanceRequest, PromptEnhanceResult } from '../../../shared/promptEnhance/prompt';
import { registerPromptEnhanceHandlers } from './handlers';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function getHandler(channel: string) {
  return vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)?.[1] as (
    event: unknown,
    payload: unknown,
  ) => Promise<unknown>;
}

function createSender() {
  return {
    id: 7,
    send: vi.fn(),
    isDestroyed: () => false,
    once: vi.fn(),
    removeListener: vi.fn(),
  };
}

const baseRequest: PromptEnhanceRequest = { requestId: 'req-1', text: '帮我做一个年度总结' };

describe('registerPromptEnhanceHandlers', () => {
  test('rejects empty text and malformed requests before calling the enhancer', async () => {
    const enhancePrompt = vi.fn();
    registerPromptEnhanceHandlers({ enhancePrompt });
    const handler = getHandler(PromptEnhanceIpcChannel.Generate);

    const empty = await handler({ sender: createSender() }, { requestId: 'r', text: '   ' });
    expect(empty).toMatchObject({ success: false, errorCode: PromptEnhanceErrorCode.EmptyInput });
    const malformed = await handler({ sender: createSender() }, { text: 'hello' });
    expect(malformed).toMatchObject({ success: false, errorCode: PromptEnhanceErrorCode.EmptyInput });
    expect(enhancePrompt).not.toHaveBeenCalled();
  });

  test('returns a structured failure when no enhancer is wired', async () => {
    registerPromptEnhanceHandlers({});
    const handler = getHandler(PromptEnhanceIpcChannel.Generate);
    const result = await handler({ sender: createSender() }, baseRequest);
    expect(result).toMatchObject({
      success: false,
      errorCode: PromptEnhanceErrorCode.RequestFailed,
      error: 'Prompt enhancer is unavailable',
    });
  });

  test('forwards progress events for the matching request and returns the result', async () => {
    const sender = createSender();
    const events: PromptEnhanceEvent[] = [];
    const result: PromptEnhanceResult = {
      success: true,
      prompt: '## 任务目标\n\n写一份年度总结',
      analysis: {
        intent: '年度总结',
        taskType: 'writing',
        deliverable: '总结文档',
        audience: '',
        assumptions: [],
        missing: [],
        needsSearch: false,
        searchQueries: [],
      },
      sources: [],
      searched: false,
      warnings: [],
    };
    const enhancePrompt = vi.fn(async (request, options) => {
      options?.onEvent?.({ requestId: request.requestId, stage: PromptEnhanceStage.Analyzing });
      options?.onEvent?.({ requestId: 'other-request', stage: PromptEnhanceStage.Writing, delta: 'ignore' });
      options?.onEvent?.({ requestId: request.requestId, stage: PromptEnhanceStage.Writing, delta: '写' });
      events.push(...[]);
      return result;
    });
    registerPromptEnhanceHandlers({ enhancePrompt });
    const handler = getHandler(PromptEnhanceIpcChannel.Generate);

    const response = await handler({ sender }, baseRequest);

    expect(response).toEqual(result);
    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(sender.send).toHaveBeenNthCalledWith(1, PromptEnhanceIpcChannel.Event, {
      requestId: 'req-1',
      stage: PromptEnhanceStage.Analyzing,
    });
    expect(sender.send).toHaveBeenNthCalledWith(2, PromptEnhanceIpcChannel.Event, {
      requestId: 'req-1',
      stage: PromptEnhanceStage.Writing,
      delta: '写',
    });
    expect(events).toHaveLength(0);
  });

  test('cancel aborts the active request and a new request with the same id replaces it', async () => {
    const sender = createSender();
    let releaseFirst!: (value: PromptEnhanceResult) => void;
    const seenSignals: AbortSignal[] = [];
    const enhancePrompt = vi.fn((request: PromptEnhanceRequest, options?: { signal?: AbortSignal }) => {
      seenSignals.push(options!.signal!);
      return new Promise<PromptEnhanceResult>(resolve => {
        if (request.text === 'first') {
          releaseFirst = resolve;
        } else {
          resolve({ success: false, errorCode: PromptEnhanceErrorCode.Cancelled, error: 'Cancelled.' });
        }
        options?.signal?.addEventListener('abort', () => {
          resolve({ success: false, errorCode: PromptEnhanceErrorCode.Cancelled, error: 'Cancelled.' });
        });
      });
    });
    registerPromptEnhanceHandlers({ enhancePrompt });
    const generate = getHandler(PromptEnhanceIpcChannel.Generate);
    const cancel = getHandler(PromptEnhanceIpcChannel.Cancel);

    const first = generate({ sender }, { requestId: 'req-1', text: 'first' });
    await Promise.resolve();
    expect(seenSignals[0].aborted).toBe(false);

    expect(cancel({ sender }, 'req-1')).toBe(true);
    expect(seenSignals[0].aborted).toBe(true);
    await expect(first).resolves.toMatchObject({ success: false, errorCode: PromptEnhanceErrorCode.Cancelled });
    expect(cancel({ sender }, 'req-1')).toBe(false);

    // Re-issuing the same id must abort an in-flight request instead of running both.
    const pending = generate({ sender }, { requestId: 'req-2', text: 'first' });
    await Promise.resolve();
    const replacement = generate({ sender }, { requestId: 'req-2', text: 'second' });
    await expect(replacement).resolves.toMatchObject({ success: false, errorCode: PromptEnhanceErrorCode.Cancelled });
    expect(seenSignals[1].aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ success: false, errorCode: PromptEnhanceErrorCode.Cancelled });
    releaseFirst({ success: false, errorCode: PromptEnhanceErrorCode.Cancelled, error: 'Cancelled.' });
    await Promise.resolve();
  });

  test('rejects enhancement when settings disable it', async () => {
    const enhancePrompt = vi.fn();
    registerPromptEnhanceHandlers({
      enhancePrompt,
      getConfig: () => ({ enabled: false }),
    });
    const handler = getHandler(PromptEnhanceIpcChannel.Generate);
    const result = await handler({ sender: createSender() }, baseRequest);
    expect(result).toMatchObject({
      success: false,
      errorCode: PromptEnhanceErrorCode.Disabled,
    });
    expect(enhancePrompt).not.toHaveBeenCalled();
  });

  test('reads and saves config through the registered channels', async () => {
    let saved = normalizePromptEnhanceConfig({ enabled: true, template: 'balanced' });
    const saveConfig = vi.fn((update: PromptEnhanceConfigUpdate) => {
      saved = applyPromptEnhanceConfigUpdate(saved, update);
      return saved;
    });
    registerPromptEnhanceHandlers({
      enhancePrompt: vi.fn(),
      getConfig: () => saved,
      saveConfig,
    });
    const getConfig = getHandler(PromptEnhanceIpcChannel.GetConfig);
    const saveHandler = getHandler(PromptEnhanceIpcChannel.SaveConfig);

    expect(await getConfig({}, undefined)).toMatchObject({
      enabled: true,
      template: 'balanced',
      depth: 'balanced',
      searchMode: 'auto',
      language: 'auto',
    });
    expect(await saveHandler({}, { template: 'writing' })).toMatchObject({
      enabled: true,
      template: 'writing',
    });
    expect(saveConfig).toHaveBeenCalledWith({ template: 'writing' });
  });

  test('aborts the request when the sender is destroyed', async () => {
    const sender = createSender();
    let signalRef: AbortSignal | undefined;
    const enhancePrompt = vi.fn((_request: PromptEnhanceRequest, options?: { signal?: AbortSignal }) => {
      signalRef = options?.signal;
      return new Promise<PromptEnhanceResult>(resolve => {
        options?.signal?.addEventListener('abort', () => {
          resolve({ success: false, errorCode: PromptEnhanceErrorCode.Cancelled, error: 'Cancelled.' });
        });
      });
    });
    registerPromptEnhanceHandlers({ enhancePrompt });
    const generate = getHandler(PromptEnhanceIpcChannel.Generate);
    const pending = generate({ sender }, baseRequest);
    await Promise.resolve();
    const destroyedListener = sender.once.mock.calls.find(([event]) => event === 'destroyed')?.[1] as () => void;
    expect(typeof destroyedListener).toBe('function');
    destroyedListener();
    expect(signalRef?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ success: false, errorCode: PromptEnhanceErrorCode.Cancelled });
  });
});
