import { PromptEnhanceErrorCode } from '../../shared/promptEnhance/constants';
import type {
  PromptEnhanceContext,
  PromptEnhanceEvent,
  PromptEnhanceResult,
} from '../../shared/promptEnhance/prompt';

export interface GeneratePromptEnhancementOptions {
  requestId: string;
  context?: PromptEnhanceContext;
  onEvent?: (event: PromptEnhanceEvent) => void;
}

export function createPromptEnhanceRequestId(): string {
  return `pe_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function generatePromptEnhancement(
  text: string,
  options: GeneratePromptEnhancementOptions,
): Promise<PromptEnhanceResult> {
  const api = window.electron?.promptEnhance;
  if (!api?.generate) {
    return {
      success: false,
      errorCode: PromptEnhanceErrorCode.RequestFailed,
      error: 'Prompt enhancement is unavailable.',
    };
  }
  let unsubscribe: (() => void) | undefined;
  if (options.onEvent && api.onEvent) {
    unsubscribe = api.onEvent((event) => {
      if (event.requestId === options.requestId) {
        options.onEvent?.(event);
      }
    });
  }
  try {
    return await api.generate({
      requestId: options.requestId,
      text,
      ...(options.context ? { context: options.context } : {}),
    });
  } catch (error) {
    return {
      success: false,
      errorCode: PromptEnhanceErrorCode.RequestFailed,
      error: error instanceof Error ? error.message : 'Failed to enhance prompt.',
    };
  } finally {
    unsubscribe?.();
  }
}

export async function cancelPromptEnhancement(requestId: string): Promise<boolean> {
  const api = window.electron?.promptEnhance;
  if (!api?.cancel || !requestId) return false;
  try {
    return await api.cancel(requestId);
  } catch {
    return false;
  }
}
