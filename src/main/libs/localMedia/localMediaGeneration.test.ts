import { afterEach, describe, expect, test, vi } from 'vitest';

import { MediaType } from '../../../shared/media/defaultPolicy';
import { MediaTaskStatus } from '../../../shared/media/constants';
import type { LocalMediaModelEntry, LocalMediaModelsConfig } from '../../../shared/media/localModels';
import { createLocalMediaGenerationHandler, type LocalMediaGenerationDeps } from './localMediaGeneration';

const imageEntry: LocalMediaModelEntry = {
  id: 'ark-image',
  label: 'Seedream',
  provider: 'volcengine-ark',
  mediaType: MediaType.Image,
  modelId: 'doubao-seedream-5-5-260628',
  baseUrl: 'https://ark.example/api/v3',
  apiKey: 'key',
  enabled: true,
  defaultSize: '2K',
};

const config = (models: LocalMediaModelEntry[]): LocalMediaModelsConfig => ({
  schemaVersion: 1,
  imageModelId: models.find(m => m.mediaType === MediaType.Image)?.id,
  videoModelId: models.find(m => m.mediaType === MediaType.Video)?.id,
  models,
});

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
}) as unknown as Response;

function buildDeps(models: LocalMediaModelEntry[], overrides: Partial<LocalMediaGenerationDeps> = {}) {
  const saved: unknown[] = [];
  const deps: LocalMediaGenerationDeps = {
    service: {
      getConfig: () => config(models),
      listModels: type => models.filter(m => m.mediaType === type),
      resolveEntry: (type, id) => models.find(m => m.mediaType === type && (!id || m.id === id) && m.enabled && m.apiKey),
      findEntryById: id => models.find(m => m.id === id),
      turnSelection: () => ({ mode: 'auto' }),
      selectModel: () => config(models),
      saveConfig: () => config(models),
      describeModels: () => [],
    } as unknown as LocalMediaGenerationDeps['service'],
    persistImages: async (_sessionId, assets) => {
      saved.push(assets);
      return {
        saved: assets.map(asset => ({
          type: 'image' as const,
          url: asset.url,
          originalUrl: asset.url,
          mimeType: 'image/png',
          filename: 'out.png',
          filePath: 'C:/work/out.png',
          localPath: 'C:/work/out.png',
        })),
        failed: [],
      };
    },
    persistVideos: async () => null,
    resolveSessionId: () => 'session-1',
    getSessionCwd: () => 'C:/work',
    getSessionReferences: () => undefined,
    formatSavedLink: asset => `[${asset.filename}](file:///${asset.filePath})`,
    translate: key => key,
    ...overrides,
  };
  return { deps, saved };
}

const request = (args: Record<string, unknown>, tool = 'lobsterai_image_generate') => ({
  tool,
  args,
  context: { sessionKey: 'session-key', toolCallId: 'call-1' },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('local image generation', () => {
  test('generates, saves and returns a file link', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ data: [{ url: 'https://cdn.example/a.png' }] })));
    const { deps, saved } = buildDeps([imageEntry]);
    const handler = createLocalMediaGenerationHandler(deps);

    const result = await handler(request({ prompt: 'a cat' }));

    expect(result.isError).toBeUndefined();
    expect(result.details).toMatchObject({ status: MediaTaskStatus.Succeeded, mediaType: MediaType.Image });
    expect(result.content[0].text).toContain('C:/work/out.png');
    expect(saved).toHaveLength(1);
  });

  test('rejects a request without a prompt', async () => {
    const { deps } = buildDeps([imageEntry]);
    const result = await createLocalMediaGenerationHandler(deps)(request({}));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('prompt is required');
  });

  test('explains how to configure a model when none is usable', async () => {
    const { deps } = buildDeps([]);
    const result = await createLocalMediaGenerationHandler(deps)(request({ prompt: 'x' }));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Settings');
  });

  test('requires exactly one source image for an image operation', async () => {
    const { deps } = buildDeps([imageEntry]);
    const result = await createLocalMediaGenerationHandler(deps)(
      request({ prompt: 'erase', imageOperation: 'erase' }),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('exactly one source image');
  });

  test('surfaces provider failures as tool errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: 'quota' } }, 429)));
    const { deps } = buildDeps([imageEntry]);
    const result = await createLocalMediaGenerationHandler(deps)(request({ prompt: 'x' }));
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('quota');
  });

  test('lists the locally configured models', async () => {
    const { deps } = buildDeps([imageEntry]);
    const result = await createLocalMediaGenerationHandler(deps)(request({ action: 'list' }));
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain(imageEntry.modelId);
    expect(result.content[0].text).toContain('API key configured: yes');
  });

  test('tells the caller that images need no polling', async () => {
    const { deps } = buildDeps([imageEntry]);
    const result = await createLocalMediaGenerationHandler(deps)(request({ action: 'status', taskId: 'x' }));
    expect(result.content[0].text).toContain('nothing to poll');
  });
});
