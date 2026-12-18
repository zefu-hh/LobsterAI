import { MediaType } from './defaultPolicy';

/**
 * Locally configured media models. A self-hosted build never talks to the
 * LuxAI media server: every image and video request is sent straight to the
 * provider the user configured here, with the user's own credentials.
 */
export const LocalMediaProvider = {
  VolcengineArk: 'volcengine-ark',
} as const;

export type LocalMediaProvider = typeof LocalMediaProvider[keyof typeof LocalMediaProvider];

export const LOCAL_MEDIA_PROVIDER_LABELS: Record<LocalMediaProvider, string> = {
  [LocalMediaProvider.VolcengineArk]: '火山方舟 (Volcengine Ark)',
};

/** kv key holding the whole local media model configuration. */
export const LocalMediaModelsStoreKey = 'media.localModels.v1';

/** Default Ark endpoint for the standard (pay-as-you-go) Ark API. */
export const ARK_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
/** Agent Plan keys must use the `/api/plan/v3` prefix instead. */
export const ARK_AGENT_PLAN_BASE_URL = 'https://ark.cn-beijing.volces.com/api/plan/v3';

export interface LocalMediaModelEntry {
  /** Stable id used by the UI and by the selected-model fields. */
  id: string;
  label: string;
  provider: LocalMediaProvider;
  mediaType: MediaType;
  /** Provider model id, e.g. `doubao-seedream-5-5-260628`. */
  modelId: string;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  /** Default image size (`2K`, `1.5K`, `1K`, or `WxH`). */
  defaultSize?: string;
  /** Default video resolution (`720p`, `1080p`). */
  defaultResolution?: string;
  defaultDurationSeconds?: number;
  /** Provider-specific extras merged into the request body. */
  extraParams?: Record<string, string | number | boolean>;
  /** Provider watermark switch; off by default for local use. */
  watermark?: boolean;
}

export interface LocalMediaModelsConfig {
  schemaVersion: 1;
  /** Master switch for local vision models; defaults to on when absent. */
  enabled?: boolean;
  /** Selected entry id for image generation. */
  imageModelId?: string;
  /** Selected entry id for video generation. */
  videoModelId?: string;
  models: LocalMediaModelEntry[];
}

export const LOCAL_MEDIA_DEFAULT_ENTRIES: readonly LocalMediaModelEntry[] = [
  {
    id: 'ark-seedream-5-5',
    label: 'Doubao Seedream 5.5',
    provider: LocalMediaProvider.VolcengineArk,
    mediaType: MediaType.Image,
    modelId: 'doubao-seedream-5-5-260628',
    baseUrl: ARK_DEFAULT_BASE_URL,
    apiKey: '',
    enabled: true,
    defaultSize: '2K',
    watermark: false,
  },
  {
    id: 'ark-seedream-5-0-pro',
    label: 'Doubao Seedream 5.0 Pro',
    provider: LocalMediaProvider.VolcengineArk,
    mediaType: MediaType.Image,
    modelId: 'doubao-seedream-5-0-pro-260628',
    baseUrl: ARK_DEFAULT_BASE_URL,
    apiKey: '',
    enabled: false,
    defaultSize: '2K',
    watermark: false,
  },
  {
    id: 'ark-seedance-1-0-pro',
    label: 'Doubao Seedance 1.0 Pro',
    provider: LocalMediaProvider.VolcengineArk,
    mediaType: MediaType.Video,
    modelId: 'doubao-seedance-1-0-pro-250528',
    baseUrl: ARK_DEFAULT_BASE_URL,
    apiKey: '',
    enabled: false,
    defaultResolution: '1080p',
    defaultDurationSeconds: 5,
    watermark: false,
  },
];

export function createDefaultLocalMediaModels(): LocalMediaModelsConfig {
  const models = LOCAL_MEDIA_DEFAULT_ENTRIES.map(entry => ({ ...entry }));
  return {
    schemaVersion: 1,
    enabled: true,
    imageModelId: models.find(entry => entry.mediaType === MediaType.Image)?.id,
    videoModelId: models.find(entry => entry.mediaType === MediaType.Video)?.id,
    models,
  };
}

const optionalString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
);

function parseEntry(value: unknown): LocalMediaModelEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = optionalString(record.id);
  const modelId = optionalString(record.modelId);
  if (!id || !modelId) return null;
  const mediaType = record.mediaType === MediaType.Video ? MediaType.Video : MediaType.Image;
  const provider = record.provider === LocalMediaProvider.VolcengineArk
    ? LocalMediaProvider.VolcengineArk
    : LocalMediaProvider.VolcengineArk;
  const extraParams = record.extraParams && typeof record.extraParams === 'object' && !Array.isArray(record.extraParams)
    ? Object.fromEntries(
      Object.entries(record.extraParams as Record<string, unknown>)
        .filter(([, item]) => ['string', 'number', 'boolean'].includes(typeof item)),
    ) as Record<string, string | number | boolean>
    : undefined;
  return {
    id,
    label: optionalString(record.label) ?? modelId,
    provider,
    mediaType,
    modelId,
    baseUrl: optionalString(record.baseUrl) ?? ARK_DEFAULT_BASE_URL,
    apiKey: typeof record.apiKey === 'string' ? record.apiKey.trim() : '',
    enabled: record.enabled !== false,
    ...(optionalString(record.defaultSize) ? { defaultSize: optionalString(record.defaultSize) } : {}),
    ...(optionalString(record.defaultResolution) ? { defaultResolution: optionalString(record.defaultResolution) } : {}),
    ...(typeof record.defaultDurationSeconds === 'number' && Number.isFinite(record.defaultDurationSeconds)
      ? { defaultDurationSeconds: record.defaultDurationSeconds } : {}),
    ...(extraParams && Object.keys(extraParams).length > 0 ? { extraParams } : {}),
    ...(typeof record.watermark === 'boolean' ? { watermark: record.watermark } : {}),
  };
}

/** Tolerant parse: unknown or damaged stored values fall back to the defaults. */
export function parseLocalMediaModels(value: unknown): LocalMediaModelsConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return createDefaultLocalMediaModels();
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1 || !Array.isArray(record.models)) return createDefaultLocalMediaModels();
  const models = record.models.map(parseEntry).filter((entry): entry is LocalMediaModelEntry => entry !== null);
  if (models.length === 0) return createDefaultLocalMediaModels();
  const pick = (candidate: unknown, mediaType: MediaType): string | undefined => {
    const id = optionalString(candidate);
    const match = models.find(entry => entry.id === id && entry.mediaType === mediaType);
    return match?.id ?? models.find(entry => entry.mediaType === mediaType)?.id;
  };
  return {
    schemaVersion: 1,
    enabled: record.enabled !== false,
    imageModelId: pick(record.imageModelId, MediaType.Image),
    videoModelId: pick(record.videoModelId, MediaType.Video),
    models,
  };
}

/** The entry a generation request should use, when it is usable at all. */
export function resolveLocalMediaEntry(
  config: LocalMediaModelsConfig,
  mediaType: MediaType,
  preferredId?: string,
): LocalMediaModelEntry | undefined {
  if (config.enabled === false) return undefined;
  const candidates = config.models.filter(entry => entry.mediaType === mediaType && entry.enabled && entry.apiKey.trim());
  if (candidates.length === 0) return undefined;
  const preferred = preferredId ? candidates.find(entry => entry.id === preferredId) : undefined;
  if (preferred) return preferred;
  const selectedId = mediaType === MediaType.Image ? config.imageModelId : config.videoModelId;
  return candidates.find(entry => entry.id === selectedId) ?? candidates[0];
}

/** Every configured entry for a media type, usable or not (for the `list` action and the UI). */
export function listLocalMediaEntries(
  config: LocalMediaModelsConfig,
  mediaType: MediaType,
): LocalMediaModelEntry[] {
  return config.models.filter(entry => entry.mediaType === mediaType);
}
