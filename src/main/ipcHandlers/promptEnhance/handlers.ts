import { ipcMain } from 'electron';

import {
  normalizePromptEnhanceConfig,
  type PromptEnhanceConfig,
  type PromptEnhanceConfigUpdate,
} from '../../../shared/promptEnhance/config';
import {
  PromptEnhanceErrorCode,
  PromptEnhanceIpcChannel,
} from '../../../shared/promptEnhance/constants';
import { normalizeEnhanceInput, type PromptEnhanceEvent, type PromptEnhanceRequest, type PromptEnhanceResult } from '../../../shared/promptEnhance/prompt';

export interface PromptEnhanceHandlerDeps {
  enhancePrompt?: (
    request: PromptEnhanceRequest,
    options?: {
      signal?: AbortSignal;
      onEvent?: (event: PromptEnhanceEvent) => void;
      config?: PromptEnhanceConfig;
    },
  ) => Promise<PromptEnhanceResult>;
  getConfig?: () => PromptEnhanceConfig | unknown;
  saveConfig?: (update: PromptEnhanceConfigUpdate) => PromptEnhanceConfig;
}

const MAX_REQUEST_ID_CHARS = 120;

function normalizeRequest(raw: unknown): { requestId: string; text: string; context?: PromptEnhanceRequest['context'] } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const rawRequestId = typeof record.requestId === 'string' ? record.requestId.trim() : '';
  if (!rawRequestId) return null;
  return {
    requestId: rawRequestId.slice(0, MAX_REQUEST_ID_CHARS),
    text: typeof record.text === 'string' ? record.text : '',
    context: record.context && typeof record.context === 'object'
      ? record.context as PromptEnhanceRequest['context']
      : undefined,
  };
}

export function registerPromptEnhanceHandlers(deps: PromptEnhanceHandlerDeps): void {
  const activeControllers = new Map<string, AbortController>();

  ipcMain.handle(PromptEnhanceIpcChannel.Generate, async (event, rawRequest: unknown) => {
    const request = normalizeRequest(rawRequest);
    if (!request) {
      return {
        success: false,
        errorCode: PromptEnhanceErrorCode.EmptyInput,
        error: 'Invalid prompt enhancement request.',
      } satisfies PromptEnhanceResult;
    }
    if (!normalizeEnhanceInput(request.text)) {
      return {
        success: false,
        errorCode: PromptEnhanceErrorCode.EmptyInput,
        error: 'Please enter a prompt to enhance first.',
      } satisfies PromptEnhanceResult;
    }
    const config = normalizePromptEnhanceConfig(deps.getConfig?.());
    if (!config.enabled) {
      return {
        success: false,
        errorCode: PromptEnhanceErrorCode.Disabled,
        error: 'Prompt enhancement is disabled in Settings.',
      } satisfies PromptEnhanceResult;
    }
    if (!deps.enhancePrompt) {
      return {
        success: false,
        errorCode: PromptEnhanceErrorCode.RequestFailed,
        error: 'Prompt enhancer is unavailable',
      } satisfies PromptEnhanceResult;
    }

    const sender = event?.sender;
    const senderId = sender?.id ?? 0;
    const activeKey = `${senderId}:${request.requestId}`;
    const controller = new AbortController();
    activeControllers.get(activeKey)?.abort();
    activeControllers.set(activeKey, controller);
    const onSenderDestroyed = () => controller.abort();
    sender?.once?.('destroyed', onSenderDestroyed);

    try {
      const onEvent = sender
        ? (item: PromptEnhanceEvent) => {
            if (controller.signal.aborted || sender.isDestroyed()) return;
            if (!item || item.requestId !== request.requestId) return;
            sender.send(PromptEnhanceIpcChannel.Event, item);
          }
        : undefined;
      return await deps.enhancePrompt(request, {
        signal: controller.signal,
        config,
        ...(onEvent ? { onEvent } : {}),
      });
    } catch (error) {
      console.error('[PromptEnhance] Failed to enhance prompt:', error);
      return {
        success: false,
        errorCode: PromptEnhanceErrorCode.RequestFailed,
        error: error instanceof Error ? error.message : 'Failed to enhance prompt',
      } satisfies PromptEnhanceResult;
    } finally {
      sender?.removeListener?.('destroyed', onSenderDestroyed);
      if (activeControllers.get(activeKey) === controller) {
        activeControllers.delete(activeKey);
      }
    }
  });

  ipcMain.handle(PromptEnhanceIpcChannel.GetConfig, () => (
    normalizePromptEnhanceConfig(deps.getConfig?.())
  ));

  ipcMain.handle(PromptEnhanceIpcChannel.SaveConfig, (_event, rawUpdate: unknown) => {
    const update = rawUpdate && typeof rawUpdate === 'object' && !Array.isArray(rawUpdate)
      ? rawUpdate as PromptEnhanceConfigUpdate
      : {};
    if (!deps.saveConfig) {
      throw new Error('Prompt enhancement config is unavailable');
    }
    return deps.saveConfig(update);
  });

  ipcMain.handle(PromptEnhanceIpcChannel.Cancel, (event, rawRequestId: unknown) => {
    const requestId = typeof rawRequestId === 'string' ? rawRequestId.trim().slice(0, MAX_REQUEST_ID_CHARS) : '';
    if (!requestId) return false;
    const activeKey = `${event?.sender?.id ?? 0}:${requestId}`;
    const controller = activeControllers.get(activeKey);
    if (!controller) return false;
    controller.abort();
    activeControllers.delete(activeKey);
    return true;
  });
}
