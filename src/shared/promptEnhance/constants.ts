export const PromptEnhanceIpcChannel = {
  Generate: 'promptEnhance:generate',
  Event: 'promptEnhance:event',
  Cancel: 'promptEnhance:cancel',
  GetConfig: 'promptEnhance:getConfig',
  SaveConfig: 'promptEnhance:saveConfig',
} as const;

export type PromptEnhanceIpcChannel =
  typeof PromptEnhanceIpcChannel[keyof typeof PromptEnhanceIpcChannel];

export const PromptEnhanceStage = {
  Analyzing: 'analyzing',
  Searching: 'searching',
  Writing: 'writing',
} as const;

export type PromptEnhanceStage =
  typeof PromptEnhanceStage[keyof typeof PromptEnhanceStage];

export const PromptEnhanceErrorCode = {
  EmptyInput: 'empty-input',
  NoModel: 'no-model',
  UnsupportedModel: 'unsupported-model',
  RequestFailed: 'request-failed',
  Timeout: 'timeout',
  Cancelled: 'cancelled',
  Disabled: 'disabled',
} as const;

export type PromptEnhanceErrorCode =
  typeof PromptEnhanceErrorCode[keyof typeof PromptEnhanceErrorCode];

export const PromptEnhanceWarning = {
  AnalysisFallback: 'analysis-fallback',
  SearchUnavailable: 'search-unavailable',
  SearchFailed: 'search-failed',
  SearchEmpty: 'search-empty',
} as const;

export type PromptEnhanceWarning =
  typeof PromptEnhanceWarning[keyof typeof PromptEnhanceWarning];

export const PromptEnhanceLanguage = {
  Zh: 'zh',
  En: 'en',
} as const;

export type PromptEnhanceLanguage =
  typeof PromptEnhanceLanguage[keyof typeof PromptEnhanceLanguage];

export const PromptEnhanceTaskType = {
  Research: 'research',
  Writing: 'writing',
  Coding: 'coding',
  Data: 'data',
  Document: 'document',
  Slide: 'slide',
  Image: 'image',
  Video: 'video',
  Planning: 'planning',
  Learning: 'learning',
  Business: 'business',
  Life: 'life',
  Other: 'other',
} as const;

export type PromptEnhanceTaskType =
  typeof PromptEnhanceTaskType[keyof typeof PromptEnhanceTaskType];

export const PROMPT_ENHANCE_LIMITS = {
  MaxInputChars: 4_000,
  MaxContextChars: 600,
  MaxPromptChars: 10_000,
  MaxSearchQueries: 3,
  MaxSearchQueryChars: 120,
  MaxResultsPerQuery: 4,
  MaxSources: 6,
  MaxSnippetChars: 240,
  MaxWebContextChars: 2_800,
  MaxAssumptions: 3,
  MaxMissing: 3,
  MaxAnalysisTokens: 1_200,
  MaxPromptTokens: 2_000,
  MaxPromptTokensConcise: 1_400,
  MaxPromptTokensDetailed: 3_000,
  MaxCustomInstructionsChars: 1_000,
  AnalysisTimeoutMs: 30_000,
  SearchPerQueryTimeoutMs: 9_000,
  SearchBudgetMs: 20_000,
  WritingTimeoutMs: 100_000,
} as const;
