import { MediaTaskStatus } from '../../../shared/media/constants';
import {
  type MediaSelection,
  MediaSelectionMode,
  MediaSelectionSource,
  MediaType,
} from '../../../shared/media/defaultPolicy';
import {
  createDefaultLocalMediaModels,
  listLocalMediaEntries,
  type LocalMediaModelEntry,
  type LocalMediaModelsConfig,
  LocalMediaModelsStoreKey,
  parseLocalMediaModels,
  resolveLocalMediaEntry,
} from '../../../shared/media/localModels';

export interface LocalMediaModelsKvPort {
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
}

/**
 * Owns the locally configured image/video models. In the self-hosted build this
 * replaces both the LuxAI model list endpoint and the server-side default
 * policy, so nothing about model choice leaves the machine.
 */
export class LocalMediaModelsService {
  constructor(private readonly kv: LocalMediaModelsKvPort) {}

  getConfig(): LocalMediaModelsConfig {
    return parseLocalMediaModels(this.kv.get(LocalMediaModelsStoreKey));
  }

  saveConfig(value: unknown): LocalMediaModelsConfig {
    const config = parseLocalMediaModels(value);
    this.kv.set(LocalMediaModelsStoreKey, config);
    return config;
  }

  /** Update only the selected model ids. */
  selectModel(mediaType: MediaType, entryId: string | null): LocalMediaModelsConfig {
    const config = this.getConfig();
    const next: LocalMediaModelsConfig = { ...config };
    if (mediaType === MediaType.Image) {
      next.imageModelId = entryId ?? undefined;
    } else {
      next.videoModelId = entryId ?? undefined;
    }
    this.kv.set(LocalMediaModelsStoreKey, next);
    return next;
  }

  listModels(mediaType: MediaType): LocalMediaModelEntry[] {
    return listLocalMediaEntries(this.getConfig(), mediaType);
  }

  /** Resolve a usable entry for a request, honouring an explicitly requested id. */
  resolveEntry(mediaType: MediaType, preferredId?: string): LocalMediaModelEntry | undefined {
    return resolveLocalMediaEntry(this.getConfig(), mediaType, preferredId);
  }

  /**
   * Turn selection for the local build: every enabled model with a key counts as
   * the user's own explicit choice, so nothing is gated on entitlement.
   */
  turnSelection(): MediaSelection {
    const config = this.getConfig();
    const image = resolveLocalMediaEntry(config, MediaType.Image);
    const video = resolveLocalMediaEntry(config, MediaType.Video);
    const selection: MediaSelection = {
      mode: image && video ? MediaSelectionMode.Auto
        : image ? MediaSelectionMode.Image
          : video ? MediaSelectionMode.Video
            : MediaSelectionMode.None,
      imagePreference: image ? 'selected' : 'off',
      videoPreference: video ? 'selected' : 'off',
      imageSource: image ? MediaSelectionSource.User : MediaSelectionSource.Off,
      videoSource: video ? MediaSelectionSource.User : MediaSelectionSource.Off,
    };
    if (image) {
      selection.imageModelId = image.id;
      selection.modelId = image.id;
      selection.modelName = image.label;
    }
    if (video) {
      selection.videoModelId = video.id;
      selection.modelId ??= video.id;
      selection.modelName ??= video.label;
    }
    return selection;
  }

  /** Shape the renderer expects from `media:getModels`. */
  describeModels(mediaType: MediaType): Array<Record<string, unknown>> {
    const config = this.getConfig();
    return listLocalMediaEntries(config, mediaType).map(entry => ({
      modelId: entry.id,
      displayName: entry.label,
      provider: entry.provider,
      mediaType: entry.mediaType,
      upstreamModelId: entry.modelId,
      baseUrl: entry.baseUrl,
      hasApiKey: Boolean(entry.apiKey.trim()),
      enabled: config.enabled !== false && entry.enabled,
      capabilities: entry.mediaType === MediaType.Image
        ? 'Text-to-image and reference-image editing'
        : 'Text-to-video and image-to-video',
      ...(entry.defaultSize ? { defaultSize: entry.defaultSize } : {}),
      ...(entry.defaultResolution ? { defaultResolution: entry.defaultResolution } : {}),
      ...(entry.defaultDurationSeconds ? { defaultDurationSeconds: entry.defaultDurationSeconds } : {}),
      generationTimeout: 300,
      pricing: {},
    }));
  }

  /** Build the local task id that `status` can resolve back to a provider task. */
  static encodeVideoTaskId(entryId: string, providerTaskId: string): string {
    return `ark:${entryId}:${providerTaskId}`;
  }

  static decodeVideoTaskId(taskId: string): { entryId: string; providerTaskId: string } | null {
    const match = /^ark:([^:]+):(.+)$/.exec(taskId.trim());
    if (!match) return null;
    return { entryId: match[1], providerTaskId: match[2] };
  }

  findEntryById(entryId: string): LocalMediaModelEntry | undefined {
    return this.getConfig().models.find(entry => entry.id === entryId);
  }
}

/** Map an Ark video task status onto the local media task vocabulary. */
export function mapArkVideoStatus(status: string): string {
  switch (status) {
    case 'succeeded':
      return MediaTaskStatus.Succeeded;
    case 'failed':
    case 'cancelled':
      return MediaTaskStatus.Failed;
    case 'queued':
      return MediaTaskStatus.Pending;
    case 'running':
    default:
      return MediaTaskStatus.Processing;
  }
}

export const LocalMediaModelsDefaults = { createDefaultLocalMediaModels };
