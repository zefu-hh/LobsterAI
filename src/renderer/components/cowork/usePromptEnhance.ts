import { useCallback, useEffect, useRef, useState } from 'react';

import {
  PromptEnhanceErrorCode,
  PromptEnhanceStage,
  type PromptEnhanceWarning,
} from '../../../shared/promptEnhance/constants';
import type {
  PromptEnhanceContext,
  PromptEnhanceResult,
} from '../../../shared/promptEnhance/prompt';
import {
  cancelPromptEnhancement,
  createPromptEnhanceRequestId,
  generatePromptEnhancement,
} from '../../services/promptEnhance';
import { PromptEnhanceStatus } from '../../services/promptEnhanceView';

export { PromptEnhanceStatus };

export type PromptEnhanceSuccessResult = Extract<PromptEnhanceResult, { success: true }>;
export type PromptEnhanceFailureResult = Extract<PromptEnhanceResult, { success: false }>;

export interface PromptEnhanceHandlers {
  /** Receives the cumulative streamed prompt; an empty string clears the input. */
  onStream?: (prompt: string) => void;
  onComplete?: (result: PromptEnhanceSuccessResult) => void;
  onError?: (result: PromptEnhanceFailureResult) => void;
}

export interface PromptEnhanceUiState {
  status: PromptEnhanceStatus;
  stage: PromptEnhanceStage | null;
  warnings: PromptEnhanceWarning[];
  errorCode: PromptEnhanceErrorCode | null;
  error: string;
}

const INITIAL_STATE: PromptEnhanceUiState = {
  status: PromptEnhanceStatus.Idle,
  stage: null,
  warnings: [],
  errorCode: null,
  error: '',
};

export interface PromptEnhanceController {
  state: PromptEnhanceUiState;
  start: (text: string, context?: PromptEnhanceContext) => void;
  cancel: () => void;
  reset: () => void;
}

export function usePromptEnhance(handlers: PromptEnhanceHandlers = {}): PromptEnhanceController {
  const [state, setState] = useState<PromptEnhanceUiState>(INITIAL_STATE);
  const requestIdRef = useRef<string | null>(null);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const run = useCallback((text: string, context?: PromptEnhanceContext) => {
    if (!text.trim()) return;
    const previousId = requestIdRef.current;
    if (previousId) void cancelPromptEnhancement(previousId);
    const requestId = createPromptEnhanceRequestId();
    requestIdRef.current = requestId;
    let streamed = '';
    setState({
      status: PromptEnhanceStatus.Running,
      stage: PromptEnhanceStage.Analyzing,
      warnings: [],
      errorCode: null,
      error: '',
    });
    handlersRef.current.onStream?.('');

    void generatePromptEnhancement(text, {
      requestId,
      context,
      onEvent: (event) => {
        if (requestIdRef.current !== requestId) return;
        setState(prev => ({ ...prev, stage: event.stage }));
        if (event.delta) {
          streamed += event.delta;
          handlersRef.current.onStream?.(streamed);
        }
      },
    }).then((result) => {
      if (requestIdRef.current !== requestId) return;
      requestIdRef.current = null;
      if (result.success) {
        setState({
          status: PromptEnhanceStatus.Done,
          stage: null,
          warnings: result.warnings,
          errorCode: null,
          error: '',
        });
        handlersRef.current.onStream?.(result.prompt);
        handlersRef.current.onComplete?.(result);
        return;
      }
      if (result.errorCode === PromptEnhanceErrorCode.Cancelled) {
        setState(INITIAL_STATE);
        return;
      }
      setState({
        status: PromptEnhanceStatus.Error,
        stage: null,
        warnings: [],
        errorCode: result.errorCode,
        error: result.error,
      });
      handlersRef.current.onError?.(result);
    });
  }, []);

  const start = useCallback((text: string, context?: PromptEnhanceContext) => {
    run(text, context);
  }, [run]);

  const stop = useCallback(() => {
    const requestId = requestIdRef.current;
    if (requestId) {
      void cancelPromptEnhancement(requestId);
      requestIdRef.current = null;
    }
    setState(INITIAL_STATE);
  }, []);

  const cancel = stop;
  const reset = stop;

  useEffect(() => () => {
    const requestId = requestIdRef.current;
    if (requestId) void cancelPromptEnhancement(requestId);
  }, []);

  return { state, start, cancel, reset };
}
