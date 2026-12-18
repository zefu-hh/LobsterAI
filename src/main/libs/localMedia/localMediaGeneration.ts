import path from 'node:path';

import { ImageProcessingOperation, LOBSTERAI_WATERMARK_TARGET, MediaDeliveryStatus, MediaProtocol, MediaTaskPhase, MediaTaskStatus, REMOVE_WATERMARK_OPERATION, TERMINAL_MEDIA_TASK_STATUSES } from '../../../shared/media/constants';
import { MediaType } from '../../../shared/media/defaultPolicy';
import type { LocalMediaModelEntry } from '../../../shared/media/localModels';
import type { MediaGenerationRequest, MediaGenerationResponse } from '../../mcp/mcpRuntime';
import type { PersistedGeneratedImageAsset, PersistGeneratedImageAssetsResult, RemoteGeneratedMediaAsset } from '../mediaAssetPersistence';
import { arkCreateVideoTask, arkGenerateImages, arkGetVideoTask } from './arkProvider';
import { LocalMediaModelsService, mapArkVideoStatus } from './localMediaModelsService';

export interface LocalMediaGenerationDeps {
  service: LocalMediaModelsService;
  /** Persist generated images into the session working directory. */
  persistImages: (sessionId: string, assets: RemoteGeneratedMediaAsset[]) => Promise<PersistGeneratedImageAssetsResult | null>;
  persistVideos: (sessionId: string, assets: RemoteGeneratedMediaAsset[]) => Promise<PersistGeneratedImageAssetsResult | null>;
  /** Resolve the Cowork session id from a DSH session key. */
  resolveSessionId: (sessionKey: string) => string | null;
  /** Session working directory, used to resolve relative reference paths. */
  getSessionCwd: (sessionId: string | null) => string | undefined;
  /** Reference images the user attached in this turn. */
  getSessionReferences: (sessionId: string | null) => Array<{ localPath?: string; remoteUrl?: string; mediaType?: string }> | undefined;
  /** Localise a persisted asset link for the tool result. */
  formatSavedLink: (asset: PersistedGeneratedImageAsset) => string;
  /** Message helper so the tool text follows the app language. */
  translate: (key: string) => string;
  /** Push a live media task status to the renderer so its progress card follows local generation. */
  emitStatus?: (sessionId: string | null, toolCallId: string, details: Record<string, unknown>) => void;
}

const VIDEO_TASK_PREFIX = 'ark:';

const IMAGE_OPERATION_PROMPTS: Record<string, string> = {
  [ImageProcessingOperation.Erase]: 'Remove the marked or described area from the image and fill it naturally.',
  [ImageProcessingOperation.EraseWatermark]: 'Remove the watermark or overlaid text from the image and reconstruct the background naturally.',
  [REMOVE_WATERMARK_OPERATION]: 'Remove the watermark or overlaid text from the image and reconstruct the background naturally.',
  [ImageProcessingOperation.Enhance]: 'Enhance this image: sharper details, cleaner edges, better lighting, no style change.',
  [ImageProcessingOperation.Beauty]: 'Retouch the portrait naturally: smooth skin, keep identity, no heavy makeup.',
  [ImageProcessingOperation.Restore]: 'Restore this old photo: repair scratches and noise, recover detail, keep it natural.',
  [ImageProcessingOperation.Matting]: 'Cut out the main subject and return it on a fully transparent background.',
};

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function collectReferenceInputs(
  args: Record<string, unknown>,
  sessionReferences: Array<{ localPath?: string; remoteUrl?: string; mediaType?: string }> | undefined,
  sessionCwd: string | undefined,
): string[] {
  const explicit: string[] = [];
  const single = stringArg(args, 'image');
  if (single) explicit.push(single);
  const many = args.images;
  if (Array.isArray(many)) {
    for (const item of many) {
      if (typeof item === 'string' && item.trim()) explicit.push(item.trim());
    }
  }
  const fromSession = (sessionReferences ?? [])
    .filter(ref => (ref.mediaType ?? 'image') === 'image')
    .map(ref => ref.localPath || ref.remoteUrl || '')
    .filter(Boolean);
  const combined = explicit.length > 0 ? explicit : fromSession;
  return combined.map(item => {
    if (item.startsWith('http://') || item.startsWith('https://') || item.startsWith('data:')) return item;
    if (item.startsWith('file://')) return item;
    return sessionCwd ? path.resolve(sessionCwd, item) : item;
  });
}

function buildImageResultText(
  deps: LocalMediaGenerationDeps,
  entry: LocalMediaModelEntry,
  result: { urls: string[]; model: string; size?: string },
  saved: PersistGeneratedImageAssetsResult | null,
  persisted: boolean,
): string {
  const lines = [
    'Image generation task created.',
    `Model: ${entry.label} (${result.model})`,
    `Status: ${MediaTaskStatus.Succeeded}`,
  ];
  if (result.size) lines.push(`Size: ${result.size}`);
  if (persisted && saved && saved.saved.length > 0) {
    lines.push(`Results:\n${saved.saved.map(asset => `  - ${deps.formatSavedLink(asset)}`).join('\n')}`);
    lines.push('The desktop has verified and saved this image. For a generation-only request, finish now with the exact Markdown file link above.');
  } else {
    lines.push(`Results:\n${result.urls.map((url, index) => `  - ![Generated image ${index + 1}](${url})`).join('\n')}`);
    lines.push('Note: the image was generated but could not be saved into the session working directory; share the URL above.');
  }
  return lines.join('\n');
}

export function createLocalMediaGenerationHandler(
  deps: LocalMediaGenerationDeps,
): (request: MediaGenerationRequest) => Promise<MediaGenerationResponse> {
  const handleImage = async (
    request: MediaGenerationRequest,
    entry: LocalMediaModelEntry,
    sessionId: string | null,
  ): Promise<MediaGenerationResponse> => {
    const { args } = request;
    const operation = stringArg(args, 'imageOperation');
    const prompt = stringArg(args, 'prompt') ?? (operation ? IMAGE_OPERATION_PROMPTS[operation] : undefined);
    if (!prompt) {
      return { content: [{ type: 'text', text: 'A prompt is required for image generation.' }], isError: true };
    }
    const sessionCwd = deps.getSessionCwd(sessionId);
    const references = collectReferenceInputs(args, deps.getSessionReferences(sessionId), sessionCwd);
    if (operation && references.length !== 1) {
      return { content: [{ type: 'text', text: 'Image processing needs exactly one source image.' }], isError: true };
    }
    const n = typeof args.n === 'number' && Number.isFinite(args.n) && args.n > 0 ? Math.min(Math.floor(args.n), 10) : 1;
    const startedAt = Date.now();
    const taskId = `local-image-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const baseDetails: Record<string, unknown> = {
      protocolVersion: MediaProtocol.Durable,
      taskId,
      mediaType: MediaType.Image,
      model: entry.modelId,
      clientStartedAt: startedAt,
    };
    deps.emitStatus?.(sessionId, request.context.toolCallId, {
      ...baseDetails,
      status: MediaTaskStatus.Pending,
      phase: MediaTaskPhase.Generating,
    });
    let result;
    try {
      result = await arkGenerateImages(entry, {
        prompt,
        referenceImages: references,
        size: stringArg(args, 'size') ?? stringArg(args, 'imageSize'),
        n,
        ...(typeof args.seed === 'number' ? { seed: args.seed } : {}),
        ...(operation === ImageProcessingOperation.Matting ? { watermark: false } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failureDetails: Record<string, unknown> = {
        ...baseDetails,
        status: MediaTaskStatus.Failed,
        errorMessage: message,
      };
      deps.emitStatus?.(sessionId, request.context.toolCallId, failureDetails);
      return {
        content: [{ type: 'text', text: `Media generation error: ${message}` }],
        isError: true,
        details: failureDetails,
      };
    }

    const assets: RemoteGeneratedMediaAsset[] = result.urls.map((url, outputIndex) => ({
      type: MediaType.Image,
      url,
      outputIndex,
      mimeType: 'image/png',
      ...(stringArg(args, 'filename') ? { filename: stringArg(args, 'filename') } : {}),
    }));
    const saved = sessionId ? await deps.persistImages(sessionId, assets) : null;
    const detailsAssets = saved && saved.saved.length > 0 ? saved.saved : assets;
    const details: Record<string, unknown> = {
      ...baseDetails,
      status: MediaTaskStatus.Succeeded,
      deliveryStatus: saved && saved.saved.length > 0 ? MediaDeliveryStatus.Saved : MediaDeliveryStatus.Failed,
      model: entry.modelId,
      upstreamModel: result.model,
      mediaType: MediaType.Image,
      assets: detailsAssets,
      ...(result.usage ? { usage: result.usage } : {}),
    };
    deps.emitStatus?.(sessionId, request.context.toolCallId, details);
    return {
      content: [{ type: 'text', text: buildImageResultText(deps, entry, result, saved, Boolean(sessionId)) }],
      details,
    };
  };

  const handleVideo = async (
    request: MediaGenerationRequest,
    entry: LocalMediaModelEntry,
    sessionId: string | null,
  ): Promise<MediaGenerationResponse> => {
    const { args } = request;
    const prompt = stringArg(args, 'prompt');
    if (!prompt) {
      return { content: [{ type: 'text', text: 'A prompt is required for video generation.' }], isError: true };
    }
    const sessionCwd = deps.getSessionCwd(sessionId);
    const references = collectReferenceInputs(args, deps.getSessionReferences(sessionId), sessionCwd);
    const firstFrame = stringArg(args, 'firstFrame') ?? references[0];
    try {
      const providerTaskId = await arkCreateVideoTask(entry, {
        prompt,
        ...(firstFrame ? { referenceImage: firstFrame } : {}),
        ...(stringArg(args, 'resolution') ? { resolution: stringArg(args, 'resolution') } : {}),
        ...(typeof args.durationSeconds === 'number' ? { durationSeconds: args.durationSeconds } : {}),
        ...(typeof args.seed === 'number' ? { seed: args.seed } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
      });
      const taskId = `${VIDEO_TASK_PREFIX}${entry.id}:${providerTaskId}`;
      const details: Record<string, unknown> = {
        protocolVersion: MediaProtocol.Durable,
        taskId,
        status: MediaTaskStatus.Pending,
        phase: MediaTaskPhase.Queued,
        canCancel: false,
        model: entry.modelId,
        upstreamModel: entry.modelId,
        mediaType: MediaType.Video,
        clientStartedAt: Date.now(),
      };
      deps.emitStatus?.(sessionId, request.context.toolCallId, details);
      return {
        content: [{ type: 'text', text: [
          'Video generation task created.',
          `Task ID: ${taskId}`,
          `Model: ${entry.label} (${entry.modelId})`,
          `Status: ${MediaTaskStatus.Pending}`,
          'This task runs on the configured provider. Call status with this task ID until it succeeds; never resubmit it.',
        ].join('\n') }],
        details,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [{ type: 'text', text: `Media generation error: ${message}` }],
        isError: true,
        details: { status: MediaTaskStatus.Failed, model: entry.label, mediaType: MediaType.Video },
      };
    }
  };

  const handleVideoStatus = async (
    request: MediaGenerationRequest,
    taskId: string,
    sessionId: string | null,
  ): Promise<MediaGenerationResponse> => {
    const decoded = LocalMediaModelsService.decodeVideoTaskId(taskId);
    const entry = decoded ? deps.service.findEntryById(decoded.entryId) : undefined;
    if (!decoded || !entry) {
      return { content: [{ type: 'text', text: `Unknown video task: ${taskId}` }], isError: true };
    }
    try {
      const task = await arkGetVideoTask(entry, decoded.providerTaskId, request.signal);
      const status = mapArkVideoStatus(task.status);
      const lines = [
        `Task ID: ${taskId}`,
        `Model: ${entry.label} (${entry.modelId})`,
        `Status: ${status}`,
      ];
      let detailsAssets: unknown[] = [];
      if (status === MediaTaskStatus.Succeeded && task.videoUrl) {
        const assets: RemoteGeneratedMediaAsset[] = [{
          type: MediaType.Video, url: task.videoUrl, outputIndex: 0, mimeType: 'video/mp4',
        }];
        const saved = sessionId ? await deps.persistVideos(sessionId, assets) : null;
        if (saved && saved.saved.length > 0) {
          detailsAssets = saved.saved;
          lines.push(`Results:\n${saved.saved.map(asset => `  - [${asset.filename}](${asset.filePath.startsWith('file:') ? asset.filePath : pathToFileHref(asset.filePath)})`).join('\n')}`);
          lines.push('The desktop has saved this video. For a generation-only request, finish by sharing the file link above directly.');
        } else {
          detailsAssets = assets;
          lines.push(`Results:\n  - ${task.videoUrl}`);
        }
      }
      if (task.error) lines.push(`Error: ${task.error}`);
      const details: Record<string, unknown> = {
        protocolVersion: MediaProtocol.Durable,
        taskId,
        status,
        model: entry.modelId,
        upstreamModel: entry.modelId,
        mediaType: MediaType.Video,
        ...(detailsAssets.length > 0 ? { assets: detailsAssets } : {}),
        ...(status === MediaTaskStatus.Succeeded ? { deliveryStatus: detailsAssets.length > 0 ? MediaDeliveryStatus.Saved : MediaDeliveryStatus.Pending } : {}),
        ...(task.error ? { errorMessage: task.error } : {}),
      };
      deps.emitStatus?.(sessionId, request.context.toolCallId, details);
      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        details,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: [{ type: 'text', text: `Media generation error: ${message}` }], isError: true };
    }
  };

  return async (request: MediaGenerationRequest): Promise<MediaGenerationResponse> => {
    const tool = request.tool;
    const mediaType = tool === 'lobsterai_video_generate' ? MediaType.Video : MediaType.Image;
    const action = stringArg(request.args, 'action') ?? 'generate';
    const sessionId = deps.resolveSessionId(request.context.sessionKey);

    if (action === 'list') {
      const models = deps.service.listModels(mediaType);
      if (models.length === 0) {
        return { content: [{ type: 'text', text: `No ${mediaType} models are configured locally. Add one in Settings → Model → Local media models.` }], isError: true };
      }
      const text = models.map(model => {
        const parts = [`### ${model.label} (model: "${model.id}")`];
        parts.push(`Provider model: ${model.modelId}`);
        parts.push(`Base URL: ${model.baseUrl}`);
        parts.push(`API key configured: ${model.apiKey.trim() ? 'yes' : 'no'}`);
        parts.push(`Enabled: ${model.enabled ? 'yes' : 'no'}`);
        if (model.defaultSize) parts.push(`Default size: ${model.defaultSize}`);
        if (model.defaultResolution) parts.push(`Default resolution: ${model.defaultResolution}`);
        if (model.defaultDurationSeconds) parts.push(`Default duration: ${model.defaultDurationSeconds}s`);
        return parts.join('\n');
      }).join('\n\n');
      return { content: [{ type: 'text', text: `Available ${mediaType} models (configured locally):\n\n${text}` }], details: { status: MediaTaskStatus.Succeeded, models } };
    }

    if (action === 'status') {
      const taskId = stringArg(request.args, 'taskId');
      if (!taskId) {
        return { content: [{ type: 'text', text: 'taskId is required for status action.' }], isError: true };
      }
      if (mediaType === MediaType.Video) return handleVideoStatus(request, taskId, sessionId);
      return {
        content: [{ type: 'text', text: `Task ${taskId}: image generation runs synchronously on the local provider, so there is nothing to poll. Call generate again only if the user asks for another image.` }],
        details: { taskId, status: MediaTaskStatus.Succeeded, mediaType: MediaType.Image },
      };
    }

    if (action === 'cancel') {
      return { content: [{ type: 'text', text: 'Cancelling a provider-side task is not supported by the local provider. Stop waiting and ask the user before submitting another task.' }], isError: true };
    }

    const preferredId = stringArg(request.args, 'model');
    const entry = deps.service.resolveEntry(mediaType, preferredId);
    if (!entry) {
      return {
        content: [{ type: 'text', text: `No usable ${mediaType} model is configured. Open Settings → Model → Local media models, add the provider base URL, model id and API key, then enable it.` }],
        isError: true,
        details: { status: MediaTaskStatus.Failed, mediaType },
      };
    }
    return mediaType === MediaType.Video
      ? handleVideo(request, entry, sessionId)
      : handleImage(request, entry, sessionId);
  };
}

function pathToFileHref(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  return `file:///${normalized.replace(/^\/+/, '')}`;
}

export const LocalMediaGeneration = { create: createLocalMediaGenerationHandler };

/** Kept so callers can tell whether a status response is terminal. */
export function isTerminalLocalMediaStatus(status: string): boolean {
  return TERMINAL_MEDIA_TASK_STATUSES.has(status);
}

export const LocalMediaWatermarkTarget = LOBSTERAI_WATERMARK_TARGET;
