import {
  normalizePromptEnhanceConfig,
  type PromptEnhanceConfig,
  PromptEnhanceDepth,
  PromptEnhanceOutputLanguage,
  PromptEnhanceSearchMode,
} from '../../shared/promptEnhance/config';
import {
  PROMPT_ENHANCE_LIMITS,
  PromptEnhanceErrorCode,
  PromptEnhanceLanguage,
  PromptEnhanceStage,
  PromptEnhanceWarning,
} from '../../shared/promptEnhance/constants';
import {
  buildAnalysisPrompt,
  buildFallbackSearchQuery,
  buildSynthesisPrompt,
  createFallbackAnalysis,
  dedupeSources,
  dropEchoSearchQueries,
  formatEnhanceContext,
  normalizeEnhanceContext,
  normalizeEnhancedPrompt,
  normalizeEnhanceInput,
  parseAnalysisOutput,
  type PromptEnhanceAnalysis,
  type PromptEnhanceEvent,
  type PromptEnhanceRequest,
  type PromptEnhanceResult,
  type PromptEnhanceSource,
  resolveEnhanceLanguage,
  sanitizeSearchQueries,
  shouldForceSearch,
} from '../../shared/promptEnhance/prompt';
import {
  type OneShotPresetResolver,
  OneShotTargetError,
  type OneShotTargetResolution,
  resolveOneShotPreset,
  resolveOneShotTarget,
  streamOneShotText,
} from './oneShotModelClient';

const ABORT_ERROR_NAME = 'AbortError';
const TIMEOUT_ERROR_NAME = 'StageTimeoutError';

export interface PromptEnhancerTimeouts {
  analysisMs: number;
  searchPerQueryMs: number;
  searchBudgetMs: number;
  writingMs: number;
}

export interface PromptEnhancerDeps {
  search?: (
    query: string,
    maxResults: number,
    signal: AbortSignal,
  ) => Promise<Array<Partial<PromptEnhanceSource>>>;
  resolveModel?: () => OneShotTargetResolution;
  resolvePreset?: OneShotPresetResolver;
  getProxyToken?: () => string | null;
  getProxyBaseUrl?: () => string | null;
  fetch?: typeof fetch;
  now?: () => Date;
  onEvent?: (event: PromptEnhanceEvent) => void;
  signal?: AbortSignal;
  timeouts?: Partial<PromptEnhancerTimeouts>;
  settings?: Partial<PromptEnhanceConfig>;
}

const createNamedError = (name: string, message: string): Error => {
  const error = new Error(message);
  error.name = name;
  return error;
};

const isAbortError = (error: unknown): boolean => (
  error instanceof Error && error.name === ABORT_ERROR_NAME
);

const isTimeoutError = (error: unknown): boolean => (
  error instanceof Error && error.name === TIMEOUT_ERROR_NAME
);

/**
 * Run one stage with its own abort controller linked to the caller's signal,
 * so a slow stage can time out without cancelling the whole pipeline.
 */
async function runStage<T>(
  parent: AbortSignal,
  timeoutMs: number,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (parent.aborted) throw createNamedError(ABORT_ERROR_NAME, 'Aborted');
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort();
  parent.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await task(controller.signal);
  } catch (error) {
    if (timedOut) throw createNamedError(TIMEOUT_ERROR_NAME, 'Request timed out');
    if (parent.aborted) throw createNamedError(ABORT_ERROR_NAME, 'Aborted');
    throw error;
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', onParentAbort);
  }
}

const formatLocalDate = (date: Date): string => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const cancelledResult = (): PromptEnhanceResult => ({
  success: false,
  errorCode: PromptEnhanceErrorCode.Cancelled,
  error: 'Cancelled.',
});

function resolveTarget(deps: PromptEnhancerDeps): OneShotTargetResolution {
  if (deps.resolveModel) return deps.resolveModel();
  return resolveOneShotTarget({
    getProxyToken: () => deps.getProxyToken?.() ?? null,
    getProxyBaseUrl: () => deps.getProxyBaseUrl?.() ?? null,
  });
}

function applyForcedSearch(
  analysis: PromptEnhanceAnalysis,
  text: string,
  force: boolean,
): PromptEnhanceAnalysis {
  if (analysis.needsSearch || !(force || shouldForceSearch(text))) return analysis;
  return { ...analysis, needsSearch: true };
}

function resolveConfiguredLanguage(
  text: string,
  contextLanguage: PromptEnhanceLanguage | undefined,
  preference: PromptEnhanceOutputLanguage,
): PromptEnhanceLanguage {
  if (preference === PromptEnhanceOutputLanguage.En) return PromptEnhanceLanguage.En;
  if (preference === PromptEnhanceOutputLanguage.Zh) return PromptEnhanceLanguage.Zh;
  return resolveEnhanceLanguage(text, contextLanguage);
}

function resolvePromptTokenBudget(depth: PromptEnhanceDepth): number {
  switch (depth) {
    case PromptEnhanceDepth.Concise:
      return PROMPT_ENHANCE_LIMITS.MaxPromptTokensConcise;
    case PromptEnhanceDepth.Detailed:
      return PROMPT_ENHANCE_LIMITS.MaxPromptTokensDetailed;
    case PromptEnhanceDepth.Balanced:
    default:
      return PROMPT_ENHANCE_LIMITS.MaxPromptTokens;
  }
}

/**
 * Two model calls around an optional web search:
 *   1. understand intent and decide whether live research is needed
 *   2. optionally search, then write the final structured prompt (streamed)
 */
export async function enhancePrompt(
  request: PromptEnhanceRequest,
  deps: PromptEnhancerDeps = {},
): Promise<PromptEnhanceResult> {
  const requestId = typeof request?.requestId === 'string' && request.requestId.trim()
    ? request.requestId.trim()
    : 'prompt-enhance';
  const settings = normalizePromptEnhanceConfig(deps.settings);
  if (!settings.enabled) {
    return {
      success: false,
      errorCode: PromptEnhanceErrorCode.Disabled,
      error: 'Prompt enhancement is disabled in Settings.',
    };
  }
  const text = normalizeEnhanceInput(request?.text);
  if (!text) {
    return {
      success: false,
      errorCode: PromptEnhanceErrorCode.EmptyInput,
      error: 'Please enter a prompt to enhance first.',
    };
  }

  const resolution = resolveTarget(deps);
  if ('error' in resolution) {
    return {
      success: false,
      errorCode: resolution.error === OneShotTargetError.UnsupportedModel
        ? PromptEnhanceErrorCode.UnsupportedModel
        : PromptEnhanceErrorCode.NoModel,
      error: resolution.detail || resolution.error,
    };
  }

  const timeouts: PromptEnhancerTimeouts = {
    analysisMs: deps.timeouts?.analysisMs ?? PROMPT_ENHANCE_LIMITS.AnalysisTimeoutMs,
    searchPerQueryMs: deps.timeouts?.searchPerQueryMs ?? PROMPT_ENHANCE_LIMITS.SearchPerQueryTimeoutMs,
    searchBudgetMs: deps.timeouts?.searchBudgetMs ?? PROMPT_ENHANCE_LIMITS.SearchBudgetMs,
    writingMs: deps.timeouts?.writingMs ?? PROMPT_ENHANCE_LIMITS.WritingTimeoutMs,
  };
  const parentSignal = deps.signal ?? new AbortController().signal;
  const now = deps.now ? deps.now() : new Date();
  const nowText = formatLocalDate(now);
  const context = normalizeEnhanceContext(request.context);
  const language = resolveConfiguredLanguage(text, context.language, settings.language);
  const contextText = formatEnhanceContext(context, language);
  const warnings: PromptEnhanceWarning[] = [];

  const emit = (event: Omit<PromptEnhanceEvent, 'requestId'>): void => {
    try {
      deps.onEvent?.({ requestId, ...event });
    } catch {
      // Progress reporting must never break generation.
    }
  };

  if (parentSignal.aborted) return cancelledResult();

  try {
    emit({ stage: PromptEnhanceStage.Analyzing });

    let target: Awaited<ReturnType<typeof resolveOneShotPreset>>;
    try {
      target = await runStage(parentSignal, timeouts.analysisMs, async (signal) => {
        const resolved = await resolveOneShotPreset(resolution.target, deps.resolvePreset, signal);
        signal.throwIfAborted();
        return resolved;
      });
    } catch (error) {
      if (isAbortError(error)) return cancelledResult();
      const message = error instanceof Error ? error.message : String(error);
      if (message === OneShotTargetError.UnsupportedModel) {
        return {
          success: false,
          errorCode: PromptEnhanceErrorCode.UnsupportedModel,
          error: message,
        };
      }
      return {
        success: false,
        errorCode: isTimeoutError(error)
          ? PromptEnhanceErrorCode.Timeout
          : PromptEnhanceErrorCode.RequestFailed,
        error: message,
      };
    }

    const analysisPrompt = buildAnalysisPrompt({ text, language, now: nowText, contextText });
    let analysis: PromptEnhanceAnalysis | null = null;
    try {
      const rawAnalysis = await runStage(parentSignal, timeouts.analysisMs, signal => (
        streamOneShotText(target, {
          system: analysisPrompt.system,
          messages: [{ role: 'user', content: analysisPrompt.user }],
          maxTokens: PROMPT_ENHANCE_LIMITS.MaxAnalysisTokens,
          lowLatency: true,
        }, { fetch: deps.fetch, signal })
      ));
      analysis = parseAnalysisOutput(rawAnalysis);
      if (!analysis) {
        console.warn('[PromptEnhancer] Analysis output was not valid JSON; using fallback analysis');
      }
    } catch (error) {
      if (parentSignal.aborted) return cancelledResult();
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[PromptEnhancer] Analysis failed; using fallback analysis: ${message}`);
    }
    if (!analysis) {
      warnings.push(PromptEnhanceWarning.AnalysisFallback);
      analysis = createFallbackAnalysis(text);
    }
    const forceSearch = settings.searchMode === PromptEnhanceSearchMode.Always;
    const searchAllowed = settings.searchMode !== PromptEnhanceSearchMode.Never;
    analysis = searchAllowed
      ? applyForcedSearch(analysis, text, forceSearch)
      : { ...analysis, needsSearch: false, searchQueries: [] };

    const modelQueries = analysis.needsSearch
      ? dropEchoSearchQueries(sanitizeSearchQueries(analysis.searchQueries), text)
      : [];
    // The keyword fallback is derived from the user's sentence by design, so it
    // bypasses the echo filter that removes copied sentences from model output.
    const fallbackQuery = analysis.needsSearch && modelQueries.length === 0
      && (forceSearch || shouldForceSearch(text))
      ? buildFallbackSearchQuery(text)
      : '';
    const queries = sanitizeSearchQueries([
      ...modelQueries,
      ...(fallbackQuery ? [fallbackQuery] : []),
    ]);
    if (analysis.needsSearch) {
      analysis = { ...analysis, searchQueries: queries };
    }
    if (analysis.needsSearch && queries.length === 0) {
      console.warn('[PromptEnhancer] Search queries were unusable; continuing without web research');
    }
    const searchAttempted = Boolean(deps.search) && queries.length > 0;
    let sources: PromptEnhanceSource[] = [];
    if (queries.length > 0) {
      emit({ stage: PromptEnhanceStage.Searching, analysis });
      if (!deps.search) {
        warnings.push(PromptEnhanceWarning.SearchUnavailable);
      } else {
        const deadline = Date.now() + timeouts.searchBudgetMs;
        let searchFailed = false;
        const collected: Array<Partial<PromptEnhanceSource>> = [];
        for (const query of queries) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            searchFailed = true;
            break;
          }
          try {
            const found = await runStage(
              parentSignal,
              Math.min(timeouts.searchPerQueryMs, remaining),
              signal => deps.search!(query, PROMPT_ENHANCE_LIMITS.MaxResultsPerQuery, signal),
            );
            collected.push(...(Array.isArray(found) ? found : []));
          } catch (error) {
            if (parentSignal.aborted) return cancelledResult();
            searchFailed = true;
            const message = error instanceof Error ? error.message : String(error);
            console.warn(`[PromptEnhancer] Web search failed for query "${query}": ${message}`);
          }
        }
        sources = dedupeSources(collected, PROMPT_ENHANCE_LIMITS.MaxSources);
        if (sources.length === 0) {
          warnings.push(searchFailed ? PromptEnhanceWarning.SearchFailed : PromptEnhanceWarning.SearchEmpty);
        }
      }
    }

    const searched = sources.length > 0;
    emit({ stage: PromptEnhanceStage.Writing, analysis, sources, searched });

    const synthesisPrompt = buildSynthesisPrompt({
      text,
      analysis,
      sources,
      searchAttempted: searchAttempted || (queries.length > 0 && !deps.search),
      language,
      now: nowText,
      contextText,
      config: settings,
    });

    let rawPrompt: string;
    try {
      rawPrompt = await runStage(parentSignal, timeouts.writingMs, signal => (
        streamOneShotText(target, {
          system: synthesisPrompt.system,
          messages: [{ role: 'user', content: synthesisPrompt.user }],
          maxTokens: resolvePromptTokenBudget(settings.depth),
          lowLatency: true,
        }, {
          fetch: deps.fetch,
          signal,
          onText: (delta) => {
            emit({ stage: PromptEnhanceStage.Writing, delta });
          },
        })
      ));
    } catch (error) {
      if (parentSignal.aborted || isAbortError(error)) return cancelledResult();
      if (isTimeoutError(error)) {
        return {
          success: false,
          errorCode: PromptEnhanceErrorCode.Timeout,
          error: 'Prompt generation timed out.',
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      if (message === OneShotTargetError.UnsupportedModel) {
        return {
          success: false,
          errorCode: PromptEnhanceErrorCode.UnsupportedModel,
          error: message,
        };
      }
      console.warn(`[PromptEnhancer] Prompt synthesis failed: ${message}`);
      return {
        success: false,
        errorCode: PromptEnhanceErrorCode.RequestFailed,
        error: message,
      };
    }

    const prompt = normalizeEnhancedPrompt(rawPrompt);
    if (!prompt) {
      return {
        success: false,
        errorCode: PromptEnhanceErrorCode.RequestFailed,
        error: 'The model returned an empty prompt.',
      };
    }

    return {
      success: true,
      prompt,
      analysis,
      sources,
      searched,
      warnings,
    };
  } catch (error) {
    if (parentSignal.aborted || isAbortError(error)) return cancelledResult();
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[PromptEnhancer] Unexpected failure: ${message}`);
    return {
      success: false,
      errorCode: PromptEnhanceErrorCode.RequestFailed,
      error: message,
    };
  }
}
