import { afterEach, describe, expect, test, vi } from 'vitest';

import { MediaType } from '../../../shared/media/defaultPolicy';
import type { LocalMediaModelEntry } from '../../../shared/media/localModels';
import { arkCreateVideoTask, arkGenerateImages, arkGetVideoTask } from './arkProvider';

const entry: LocalMediaModelEntry = {
  id: 'ark-image',
  label: 'Seedream',
  provider: 'volcengine-ark',
  mediaType: MediaType.Image,
  modelId: 'doubao-seedream-5-5-260628',
  baseUrl: 'https://ark.example/api/v3/',
  apiKey: ' secret-key ',
  enabled: true,
  defaultSize: '2K',
  watermark: false,
};

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
}) as unknown as Response;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('arkGenerateImages', () => {
  test('sends a text-to-image request with the configured model, size and no watermark', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ url: 'https://cdn.example/a.png', size: '2048x2048' }] }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await arkGenerateImages(entry, { prompt: 'a cat' });

    expect(result.urls).toEqual(['https://cdn.example/a.png']);
    expect(result.size).toBe('2048x2048');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ark.example/api/v3/images/generations');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret-key');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'doubao-seedream-5-5-260628',
      prompt: 'a cat',
      size: '2K',
      watermark: false,
      response_format: 'url',
    });
    expect(body.image).toBeUndefined();
  });

  test('passes a single reference image as `image` and many as an array', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ url: 'https://cdn.example/b.png' }] }));
    vi.stubGlobal('fetch', fetchMock);

    await arkGenerateImages(entry, { prompt: 'edit', referenceImages: ['data:image/png;base64,AAA'] });
    let body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.image).toBe('data:image/png;base64,AAA');

    fetchMock.mockClear();
    await arkGenerateImages(entry, {
      prompt: 'fuse',
      referenceImages: ['https://cdn.example/1.png', 'https://cdn.example/2.png'],
    });
    body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.image).toEqual(['https://cdn.example/1.png', 'https://cdn.example/2.png']);
  });

  test('requests a group of images when n > 1', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ url: 'https://cdn.example/1.png' }] }));
    vi.stubGlobal('fetch', fetchMock);

    await arkGenerateImages(entry, { prompt: 'comic', n: 4 });

    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.sequential_image_generation).toBe('auto');
    expect(body.sequential_image_generation_options).toEqual({ max_images: 4 });
  });

  test('normalises an explicit pixel size and honours a watermark override', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ url: 'https://cdn.example/c.png' }] }));
    vi.stubGlobal('fetch', fetchMock);

    await arkGenerateImages(entry, { prompt: 'p', size: '1024X1024', watermark: true });

    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.size).toBe('1024x1024');
    expect(body.watermark).toBe(true);
  });

  test('surfaces the provider error message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(
      { error: { code: 'AuthenticationError', message: 'invalid key' } }, 401,
    )));

    await expect(arkGenerateImages(entry, { prompt: 'p' })).rejects.toThrow('AuthenticationError: invalid key');
  });

  test('fails clearly when the provider returns no image', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ data: [] })));
    await expect(arkGenerateImages(entry, { prompt: 'p' })).rejects.toThrow('Ark returned no image.');
  });
});

describe('ark video helpers', () => {
  const videoEntry: LocalMediaModelEntry = {
    ...entry,
    id: 'ark-video',
    mediaType: MediaType.Video,
    modelId: 'doubao-seedance-1-0-pro-250528',
    defaultSize: undefined,
    defaultResolution: '1080p',
    defaultDurationSeconds: 5,
  };

  test('creates a task and returns its id', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'task-1' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(arkCreateVideoTask(videoEntry, { prompt: 'waves' })).resolves.toBe('task-1');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ark.example/api/v3/contents/generations/tasks');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ model: videoEntry.modelId, resolution: '1080p', duration: 5, watermark: false });
    expect(body.content).toEqual([{ type: 'text', text: 'waves' }]);
  });

  test('adds the first frame as an image_url content part', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'task-2' }));
    vi.stubGlobal('fetch', fetchMock);

    await arkCreateVideoTask(videoEntry, { prompt: 'pan', referenceImage: 'https://cdn.example/f.png' });

    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.content).toEqual([
      { type: 'image_url', image_url: { url: 'https://cdn.example/f.png' } },
      { type: 'text', text: 'pan' },
    ]);
  });

  test('reads a task and exposes the finished video url', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      status: 'succeeded',
      content: { video_url: 'https://cdn.example/v.mp4' },
    })));

    await expect(arkGetVideoTask(videoEntry, 'task-1')).resolves.toEqual({
      taskId: 'task-1',
      status: 'succeeded',
      videoUrl: 'https://cdn.example/v.mp4',
    });
  });
});
