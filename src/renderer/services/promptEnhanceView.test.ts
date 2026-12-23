import { describe, expect, test } from 'vitest';

import { PromptEnhanceErrorCode } from '../../shared/promptEnhance/constants';
import {
  isPromptEnhanceCancelKey,
  PromptEnhanceStatus,
  resolvePromptEnhanceDraftFlush,
  resolvePromptEnhanceErrorMessageKey,
  shouldDismissPromptEnhance,
} from './promptEnhanceView';

describe('promptEnhanceView', () => {
  test('flushes a finished enhancement result when switching away from its draft', () => {
    const snapshot = { draftKey: 'session-a', output: 'enhanced' };

    expect(resolvePromptEnhanceDraftFlush(snapshot, 'session-b', 'enhanced')).toEqual({
      sessionId: 'session-a',
      draft: 'enhanced',
    });
    expect(resolvePromptEnhanceDraftFlush(snapshot, 'session-a', 'enhanced')).toBeNull();
    expect(resolvePromptEnhanceDraftFlush(snapshot, 'session-b', 'edited')).toBeNull();
    expect(resolvePromptEnhanceDraftFlush(null, 'session-b', 'enhanced')).toBeNull();
  });

  test('dismisses completion or error state when the input is emptied, but not while running', () => {
    expect(shouldDismissPromptEnhance(PromptEnhanceStatus.Done, '')).toBe(true);
    expect(shouldDismissPromptEnhance(PromptEnhanceStatus.Done, '   ')).toBe(true);
    expect(shouldDismissPromptEnhance(PromptEnhanceStatus.Error, '')).toBe(true);
    expect(shouldDismissPromptEnhance(PromptEnhanceStatus.Running, '')).toBe(false);
    expect(shouldDismissPromptEnhance(PromptEnhanceStatus.Idle, '')).toBe(false);
    expect(shouldDismissPromptEnhance(PromptEnhanceStatus.Done, 'enhanced')).toBe(false);
  });

  test('recognizes Escape as cancel only outside IME composition', () => {
    expect(isPromptEnhanceCancelKey('Escape')).toBe(true);
    expect(isPromptEnhanceCancelKey('Escape', true)).toBe(false);
    expect(isPromptEnhanceCancelKey('Enter')).toBe(false);
  });

  test('maps failure codes to user-facing message keys', () => {
    expect(resolvePromptEnhanceErrorMessageKey(PromptEnhanceErrorCode.NoModel)).toBe('promptEnhanceErrorNoModel');
    expect(resolvePromptEnhanceErrorMessageKey(PromptEnhanceErrorCode.UnsupportedModel)).toBe('promptEnhanceErrorUnsupportedModel');
    expect(resolvePromptEnhanceErrorMessageKey(PromptEnhanceErrorCode.Timeout)).toBe('promptEnhanceErrorTimeout');
    expect(resolvePromptEnhanceErrorMessageKey(PromptEnhanceErrorCode.Disabled)).toBe('promptEnhanceErrorDisabled');
    expect(resolvePromptEnhanceErrorMessageKey(PromptEnhanceErrorCode.RequestFailed)).toBe('promptEnhanceErrorRequestFailed');
  });
});
