import { PromptEnhanceErrorCode } from '../../shared/promptEnhance/constants';

export const PromptEnhanceStatus = {
  Idle: 'idle',
  Running: 'running',
  Done: 'done',
  Error: 'error',
} as const;

export type PromptEnhanceStatus = typeof PromptEnhanceStatus[keyof typeof PromptEnhanceStatus];

export interface PromptEnhanceDraftSnapshot {
  draftKey: string;
  output: string;
}

export interface PromptEnhanceDraftWrite {
  sessionId: string;
  draft: string;
}

/**
 * When a finished enhancement's draft is left behind, keep its result if the
 * input still holds it; during streaming the draft already keeps the original.
 */
export function resolvePromptEnhanceDraftFlush(
  snapshot: PromptEnhanceDraftSnapshot | null,
  nextDraftKey: string,
  currentValue: string,
): PromptEnhanceDraftWrite | null {
  if (!snapshot) return null;
  if (snapshot.draftKey === nextDraftKey) return null;
  if (currentValue !== snapshot.output) return null;
  return { sessionId: snapshot.draftKey, draft: snapshot.output };
}

/** An emptied input after completion/failure closes the enhancement session. */
export function shouldDismissPromptEnhance(
  status: PromptEnhanceStatus,
  currentValue: string,
): boolean {
  if (currentValue.trim().length > 0) return false;
  return status === PromptEnhanceStatus.Done || status === PromptEnhanceStatus.Error;
}

export function isPromptEnhanceCancelKey(key: string, isComposing = false): boolean {
  return !isComposing && key === 'Escape';
}

export function resolvePromptEnhanceErrorMessageKey(code: PromptEnhanceErrorCode): string {
  switch (code) {
    case PromptEnhanceErrorCode.NoModel:
      return 'promptEnhanceErrorNoModel';
    case PromptEnhanceErrorCode.UnsupportedModel:
      return 'promptEnhanceErrorUnsupportedModel';
    case PromptEnhanceErrorCode.Timeout:
      return 'promptEnhanceErrorTimeout';
    case PromptEnhanceErrorCode.EmptyInput:
      return 'promptEnhanceErrorEmptyInput';
    case PromptEnhanceErrorCode.Disabled:
      return 'promptEnhanceErrorDisabled';
    case PromptEnhanceErrorCode.RequestFailed:
    default:
      return 'promptEnhanceErrorRequestFailed';
  }
}
