export const ModelThinkingLevel = {
  Off: 'off',
  Minimal: 'minimal',
  Low: 'low',
  Medium: 'medium',
  High: 'high',
  XHigh: 'xhigh',
  Max: 'max',
} as const;

export type ModelThinkingLevel =
  typeof ModelThinkingLevel[keyof typeof ModelThinkingLevel];

export const OpenClawThinkingLevel = {
  Off: 'off',
  Minimal: 'minimal',
  Low: 'low',
  Medium: 'medium',
  High: 'high',
  XHigh: 'xhigh',
} as const;

export type OpenClawThinkingLevel =
  typeof OpenClawThinkingLevel[keyof typeof OpenClawThinkingLevel];

export interface ModelThinkingOption {
  level: ModelThinkingLevel;
  openclawLevel: OpenClawThinkingLevel;
}

export interface ModelThinkingConfig {
  options: ModelThinkingOption[];
  defaultLevel: ModelThinkingLevel;
}

const MODEL_THINKING_LEVEL_VALUES = new Set<string>(
  Object.values(ModelThinkingLevel),
);
const OPENCLAW_THINKING_LEVEL_VALUES = new Set<string>(
  Object.values(OpenClawThinkingLevel),
);

export const parseModelThinkingLevel = (
  value: unknown,
): ModelThinkingLevel | undefined => (
  typeof value === 'string' && MODEL_THINKING_LEVEL_VALUES.has(value)
    ? value as ModelThinkingLevel
    : undefined
);

export const parseOpenClawThinkingLevel = (
  value: unknown,
): OpenClawThinkingLevel | undefined => (
  typeof value === 'string' && OPENCLAW_THINKING_LEVEL_VALUES.has(value)
    ? value as OpenClawThinkingLevel
    : undefined
);

export const parseModelThinkingConfig = (
  value: unknown,
): ModelThinkingConfig | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.options) || candidate.options.length === 0) {
    return undefined;
  }

  const options: ModelThinkingOption[] = [];
  const seenLevels = new Set<ModelThinkingLevel>();
  const seenOpenClawLevels = new Set<OpenClawThinkingLevel>();
  for (const rawOption of candidate.options) {
    if (!rawOption || typeof rawOption !== 'object' || Array.isArray(rawOption)) {
      return undefined;
    }
    const option = rawOption as Record<string, unknown>;
    const level = parseModelThinkingLevel(option.level);
    const openclawLevel = parseOpenClawThinkingLevel(option.openclawLevel);
    if (
      !level
      || !openclawLevel
      || seenLevels.has(level)
      || seenOpenClawLevels.has(openclawLevel)
      || (level === ModelThinkingLevel.Off) !== (openclawLevel === OpenClawThinkingLevel.Off)
    ) {
      return undefined;
    }
    seenLevels.add(level);
    seenOpenClawLevels.add(openclawLevel);
    options.push({ level, openclawLevel });
  }
  if (options.length === 1 && options[0]?.level === ModelThinkingLevel.Off) {
    return undefined;
  }

  const defaultLevel = parseModelThinkingLevel(candidate.defaultLevel);
  if (!defaultLevel || !seenLevels.has(defaultLevel)) {
    return undefined;
  }

  return { options, defaultLevel };
};

/** Levels offered when configuring a custom model. `Max` maps to `xhigh` on the wire. */
export const CUSTOM_MODEL_THINKING_LEVEL_CHOICES: readonly ModelThinkingLevel[] = [
  ModelThinkingLevel.Off,
  ModelThinkingLevel.Minimal,
  ModelThinkingLevel.Low,
  ModelThinkingLevel.Medium,
  ModelThinkingLevel.High,
  ModelThinkingLevel.Max,
];

/** Safe starter levels for a newly enabled custom thinking model. */
export const DEFAULT_CUSTOM_MODEL_THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  ModelThinkingLevel.Low,
  ModelThinkingLevel.Medium,
  ModelThinkingLevel.High,
];

/**
 * Build a stored thinking config from the product levels the user enabled.
 * Returns undefined when no level is selected so the model keeps plain output.
 */
export const buildModelThinkingConfig = (
  levels: readonly ModelThinkingLevel[],
  defaultLevel?: ModelThinkingLevel,
): ModelThinkingConfig | undefined => {
  const seen = new Set<ModelThinkingLevel>();
  const seenOpenClaw = new Set<OpenClawThinkingLevel>();
  const options: ModelThinkingOption[] = [];
  for (const level of levels) {
    if (seen.has(level)) continue;
    const openclawLevel = level === ModelThinkingLevel.Max
      ? OpenClawThinkingLevel.XHigh
      : level === ModelThinkingLevel.XHigh
        ? OpenClawThinkingLevel.XHigh
        : level;
    if (!Object.values(OpenClawThinkingLevel).includes(openclawLevel as OpenClawThinkingLevel)) continue;
    if (seenOpenClaw.has(openclawLevel as OpenClawThinkingLevel)) continue;
    seen.add(level);
    seenOpenClaw.add(openclawLevel as OpenClawThinkingLevel);
    options.push({ level, openclawLevel });
  }
  if (options.length === 0) return undefined;
  if (options.length === 1 && options[0].level === ModelThinkingLevel.Off) return undefined;
  const selectedDefault = defaultLevel && options.some(option => option.level === defaultLevel)
    ? defaultLevel
    : options.find(option => option.level === ModelThinkingLevel.High)?.level
      ?? options.find(option => option.level !== ModelThinkingLevel.Off)?.level
      ?? options[0].level;
  return { options, defaultLevel: selectedDefault };
};

export const getModelThinkingLevels = (
  config: ModelThinkingConfig,
): ModelThinkingLevel[] => config.options.map(option => option.level);

export const resolveOpenClawThinkingLevel = (
  config: ModelThinkingConfig,
  level: ModelThinkingLevel,
): OpenClawThinkingLevel | undefined => (
  config.options.find(option => option.level === level)?.openclawLevel
);

export const resolveProductThinkingLevel = (
  config: ModelThinkingConfig,
  openclawLevel: OpenClawThinkingLevel,
): ModelThinkingLevel | undefined => (
  config.options.find(option => option.openclawLevel === openclawLevel)?.level
);
