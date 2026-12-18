import crypto from 'node:crypto';

import { MediaTaskStatus } from '../../../shared/media/constants';
import { MediaType } from '../../../shared/media/defaultPolicy';
import {
  ARK_DEFAULT_BASE_URL,
  type LocalMediaModelEntry,
  LocalMediaProvider,
} from '../../../shared/media/localModels';

export interface ArkImageResult {
  urls: string[];
  model: string;
  size?: string;
  usage?: Record<string, unknown>;
}

export interface ArkVideoTask {
  taskId: string;
  status: string;
  videoUrl?: string;
  error?: string;
}

const ARK_IMAGE_TIMEOUT_MS = 300_000;
const ARK_VIDEO_CREATE_TIMEOUT_MS = 120_000;
const ARK_VIDEO_POLL_TIMEOUT_MS = 60_000;
const ARK_STANDARD_API_PATH = '/api/v3';
const ARK_AGENT_PLAN_API_PATH = '/api/plan/v3';

const joinUrl = (baseUrl: string, path: string): string => (
  `${baseUrl.replace(/\/+$/, '')}${path}`
);

/**
 * Agent Plan API keys (`ark-...`) only authenticate against `/api/plan/v3`,
 * while standard Ark keys only authenticate against `/api/v3`. Users usually
 * keep the default `/api/v3` base URL in Settings, so try the matching
 * endpoint first and fall back once on an authentication failure.
 */
const resolveArkBaseUrls = (entry: LocalMediaModelEntry): string[] => {
  const primary = (entry.baseUrl?.trim() || ARK_DEFAULT_BASE_URL).replace(/\/+$/, '');
  let alternate: string | null = null;
  if (primary.endsWith(ARK_STANDARD_API_PATH)) {
    alternate = `${primary.slice(0, -ARK_STANDARD_API_PATH.length)}${ARK_AGENT_PLAN_API_PATH}`;
  } else if (primary.endsWith(ARK_AGENT_PLAN_API_PATH)) {
    alternate = `${primary.slice(0, -ARK_AGENT_PLAN_API_PATH.length)}${ARK_STANDARD_API_PATH}`;
  }
  if (!alternate) return [primary];
  const preferAgentPlan = entry.apiKey.trim().startsWith('ark-');
  if (!preferAgentPlan) return [primary, alternate];
  return primary.endsWith(ARK_AGENT_PLAN_API_PATH)
    ? [primary, alternate]
    : [alternate, primary];
};

const isArkAuthFailure = (status: number, payload: Record<string, unknown>): boolean => {
  if (status === 401 || status === 403) return true;
  const error = payload.error;
  if (!error || typeof error !== 'object') return false;
  const record = error as Record<string, unknown>;
  const code = typeof record.code === 'string' ? record.code : '';
  const message = typeof record.message === 'string' ? record.message : '';
  return /AuthenticationError|Unauthorized/i.test(code)
    || /api key|authentication|unauthorized/i.test(message);
};

const authHeaders = (entry: LocalMediaModelEntry): Record<string, string> => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${entry.apiKey.trim()}`,
});

async function fetchArkJson(
  entry: LocalMediaModelEntry,
  apiPath: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ response: Response; payload: Record<string, unknown>; baseUrl: string }> {
  const candidates = resolveArkBaseUrls(entry);
  let last: { response: Response; payload: Record<string, unknown>; baseUrl: string } | null = null;
  for (let index = 0; index < candidates.length; index += 1) {
    const baseUrl = candidates[index];
    const attemptSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    const response = await fetch(joinUrl(baseUrl, apiPath), {
      ...init,
      signal: attemptSignal,
    });
    const payload = await readJson(response);
    last = { response, payload, baseUrl };
    if (response.ok) return last;
    if (index >= candidates.length - 1 || !isArkAuthFailure(response.status, payload)) break;
    console.debug(`[ArkProvider] ${apiPath} rejected the credential on one Ark endpoint; retrying the alternate endpoint`);
  }
  if (!last) throw new Error('Ark request was not attempted.');
  return last;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) as Record<string, unknown> : {};
  } catch {
    return { raw: text };
  }
}

function describeArkError(body: Record<string, unknown>, status: number): string {
  const error = body.error;
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    const code = typeof record.code === 'string' ? record.code : '';
    const message = typeof record.message === 'string' ? record.message : '';
    const text = [code, message].filter(Boolean).join(': ');
    if (text) return text;
  }
  if (typeof body.message === 'string' && body.message.trim()) return body.message;
  return `Ark request failed with HTTP ${status}`;
}

/** Normalize a tool-supplied size into something Ark accepts. */
function normalizeImageSize(entry: LocalMediaModelEntry, requested?: string): string | undefined {
  const raw = (requested ?? entry.defaultSize ?? '').trim();
  if (!raw) return undefined;
  const upper = raw.toUpperCase();
  if (upper === '1K' || upper === '1.5K' || upper === '2K' || upper === '4K') return upper;
  if (/^\d{2,5}x\d{2,5}$/i.test(raw)) return raw.toLowerCase();
  return entry.defaultSize;
}

/**
 * Generate or edit images with a Volcengine Ark Seedream model.
 * `referenceImages` may hold https URLs or `data:` URLs; Ark accepts both.
 */
export async function arkGenerateImages(
  entry: LocalMediaModelEntry,
  input: {
    prompt: string;
    referenceImages?: string[];
    size?: string;
    n?: number;
    watermark?: boolean;
    seed?: number;
    signal?: AbortSignal;
  },
): Promise<ArkImageResult> {
  const body: Record<string, unknown> = {
    model: entry.modelId,
    prompt: input.prompt,
    response_format: 'url',
  };
  const size = normalizeImageSize(entry, input.size);
  if (size) body.size = size;
  if (entry.watermark !== undefined || input.watermark !== undefined) {
    body.watermark = input.watermark ?? entry.watermark === true;
  }
  if (typeof input.seed === 'number' && Number.isFinite(input.seed)) body.seed = input.seed;
  const references = (input.referenceImages ?? []).map(item => item.trim()).filter(Boolean);
  if (references.length === 1) body.image = references[0];
  else if (references.length > 1) body.image = references;
  if (input.n && input.n > 1) {
    body.sequential_image_generation = 'auto';
    body.sequential_image_generation_options = { max_images: Math.min(input.n, 10) };
  }
  if (entry.extraParams) Object.assign(body, entry.extraParams);

  const { response, payload } = await fetchArkJson(
    entry,
    '/images/generations',
    {
      method: 'POST',
      headers: authHeaders(entry),
      body: JSON.stringify(body),
    },
    ARK_IMAGE_TIMEOUT_MS,
    input.signal,
  );
  if (!response.ok) throw new Error(describeArkError(payload, response.status));

  const data = Array.isArray(payload.data) ? payload.data : [];
  const urls = data
    .map(item => (item && typeof item === 'object' ? (item as Record<string, unknown>) : {}))
    .map(item => (typeof item.url === 'string' ? item.url : ''))
    .filter(Boolean);
  if (urls.length === 0) throw new Error('Ark returned no image.');
  return {
    urls,
    model: entry.modelId,
    ...(typeof data[0] === 'object' && data[0] && typeof (data[0] as Record<string, unknown>).size === 'string'
      ? { size: (data[0] as Record<string, unknown>).size as string }
      : {}),
    ...(payload.usage && typeof payload.usage === 'object' ? { usage: payload.usage as Record<string, unknown> } : {}),
  };
}

function videoContent(prompt: string, referenceImage?: string): unknown[] {
  const content: unknown[] = [];
  if (referenceImage?.trim()) {
    content.push({ type: 'image_url', image_url: { url: referenceImage.trim() } });
  }
  content.push({ type: 'text', text: prompt });
  return content;
}

/** Create an Ark video generation task and return its id. */
export async function arkCreateVideoTask(
  entry: LocalMediaModelEntry,
  input: {
    prompt: string;
    referenceImage?: string;
    resolution?: string;
    durationSeconds?: number;
    watermark?: boolean;
    seed?: number;
    signal?: AbortSignal;
  },
): Promise<string> {
  const body: Record<string, unknown> = {
    model: entry.modelId,
    content: videoContent(input.prompt, input.referenceImage),
  };
  const resolution = (input.resolution ?? entry.defaultResolution ?? '').trim();
  if (resolution) body.resolution = resolution;
  const duration = input.durationSeconds ?? entry.defaultDurationSeconds;
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
    body.duration = Math.round(duration);
  }
  if (entry.watermark !== undefined || input.watermark !== undefined) {
    body.watermark = input.watermark ?? entry.watermark === true;
  }
  if (typeof input.seed === 'number' && Number.isFinite(input.seed)) body.seed = input.seed;
  if (entry.extraParams) Object.assign(body, entry.extraParams);

  const { response, payload } = await fetchArkJson(
    entry,
    '/contents/generations/tasks',
    {
      method: 'POST',
      headers: authHeaders(entry),
      body: JSON.stringify(body),
    },
    ARK_VIDEO_CREATE_TIMEOUT_MS,
    input.signal,
  );
  if (!response.ok) throw new Error(describeArkError(payload, response.status));
  const id = typeof payload.id === 'string' ? payload.id.trim() : '';
  if (!id) throw new Error('Ark did not return a video task id.');
  return id;
}

/** Read an Ark video task once. */
export async function arkGetVideoTask(
  entry: LocalMediaModelEntry,
  taskId: string,
  signal?: AbortSignal,
): Promise<ArkVideoTask> {
  const { response, payload } = await fetchArkJson(
    entry,
    `/contents/generations/tasks/${encodeURIComponent(taskId)}`,
    {
      method: 'GET',
      headers: authHeaders(entry),
    },
    ARK_VIDEO_POLL_TIMEOUT_MS,
    signal,
  );
  if (!response.ok) throw new Error(describeArkError(payload, response.status));
  const status = typeof payload.status === 'string' ? payload.status : MediaTaskStatus.Pending;
  const content = payload.content && typeof payload.content === 'object'
    ? payload.content as Record<string, unknown> : {};
  const videoUrl = typeof content.video_url === 'string' ? content.video_url : undefined;
  const error = typeof payload.error === 'object' && payload.error
    ? describeArkError({ error: payload.error }, response.status)
    : undefined;
  return { taskId, status, ...(videoUrl ? { videoUrl } : {}), ...(error ? { error } : {}) };
}

/** Locally minted task id for an Ark video task, so `status` can find it again. */
export function createLocalMediaTaskId(): string {
  return `local-${crypto.randomUUID()}`;
}

export const LocalMediaProviderBaseUrls: Record<LocalMediaProvider, string> = {
  [LocalMediaProvider.VolcengineArk]: ARK_DEFAULT_BASE_URL,
};

export const isLocalImageEntry = (entry: LocalMediaModelEntry): boolean => entry.mediaType === MediaType.Image;
