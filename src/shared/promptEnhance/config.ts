import { PROMPT_ENHANCE_LIMITS } from './constants';

/**
 * User-configurable prompt enhancement settings. Stored in the app kv store
 * and applied by the main-process enhancer on every request.
 */

export const PROMPT_ENHANCE_CONFIG_STORE_KEY = 'prompt_enhance_config';

export const PromptEnhanceTemplateId = {
  Balanced: 'balanced',
  Concise: 'concise',
  Detailed: 'detailed',
  Coding: 'coding',
  Writing: 'writing',
  Research: 'research',
  Data: 'data',
  Custom: 'custom',
} as const;

export type PromptEnhanceTemplateId =
  typeof PromptEnhanceTemplateId[keyof typeof PromptEnhanceTemplateId];

export const PromptEnhanceDepth = {
  Concise: 'concise',
  Balanced: 'balanced',
  Detailed: 'detailed',
} as const;

export type PromptEnhanceDepth =
  typeof PromptEnhanceDepth[keyof typeof PromptEnhanceDepth];

export const PromptEnhanceSearchMode = {
  Auto: 'auto',
  Always: 'always',
  Never: 'never',
} as const;

export type PromptEnhanceSearchMode =
  typeof PromptEnhanceSearchMode[keyof typeof PromptEnhanceSearchMode];

export const PromptEnhanceOutputLanguage = {
  Auto: 'auto',
  Zh: 'zh',
  En: 'en',
} as const;

export type PromptEnhanceOutputLanguage =
  typeof PromptEnhanceOutputLanguage[keyof typeof PromptEnhanceOutputLanguage];

export interface PromptEnhanceConfig {
  enabled: boolean;
  template: PromptEnhanceTemplateId;
  depth: PromptEnhanceDepth;
  searchMode: PromptEnhanceSearchMode;
  language: PromptEnhanceOutputLanguage;
  customInstructions: string;
}

export type PromptEnhanceConfigUpdate = Partial<PromptEnhanceConfig>;

export interface PromptEnhanceTemplateDefinition {
  id: PromptEnhanceTemplateId;
  nameKey: string;
  descriptionKey: string;
  /** Appended to the synthesis system prompt as task-specific guidance. */
  instruction: string;
}

export const DEFAULT_PROMPT_ENHANCE_CONFIG: PromptEnhanceConfig = {
  enabled: true,
  template: PromptEnhanceTemplateId.Balanced,
  depth: PromptEnhanceDepth.Balanced,
  searchMode: PromptEnhanceSearchMode.Auto,
  language: PromptEnhanceOutputLanguage.Auto,
  customInstructions: '',
};

export const PROMPT_ENHANCE_TEMPLATES: readonly PromptEnhanceTemplateDefinition[] = [
  {
    id: PromptEnhanceTemplateId.Balanced,
    nameKey: 'promptEnhanceTemplateBalancedName',
    descriptionKey: 'promptEnhanceTemplateBalancedDesc',
    instruction: '',
  },
  {
    id: PromptEnhanceTemplateId.Concise,
    nameKey: 'promptEnhanceTemplateConciseName',
    descriptionKey: 'promptEnhanceTemplateConciseDesc',
    instruction: 'Keep the prompt compact and direct: focus on the single most important outcome, drop optional sections, and avoid over-specifying details the user did not imply.',
  },
  {
    id: PromptEnhanceTemplateId.Detailed,
    nameKey: 'promptEnhanceTemplateDetailedName',
    descriptionKey: 'promptEnhanceTemplateDetailedDesc',
    instruction: 'Produce a thorough, requirement-grade brief: cover scope, constraints, edge cases, acceptance criteria and a concrete output format. Add examples or checklists only where they materially improve the result.',
  },
  {
    id: PromptEnhanceTemplateId.Coding,
    nameKey: 'promptEnhanceTemplateCodingName',
    descriptionKey: 'promptEnhanceTemplateCodingDesc',
    instruction: 'This is a software engineering task. Make the target language/stack and runtime explicit; specify inputs, outputs and edge cases, constraints (performance, security, compatibility), module or file expectations, acceptance criteria, and how to verify the result with tests or commands. Prefer concrete, testable requirements over general advice.',
  },
  {
    id: PromptEnhanceTemplateId.Writing,
    nameKey: 'promptEnhanceTemplateWritingName',
    descriptionKey: 'promptEnhanceTemplateWritingDesc',
    instruction: 'This is a writing and communication task. Make the audience, purpose, tone, structure, length and style constraints explicit; preserve every fact and term the user supplied; state clearly what to avoid.',
  },
  {
    id: PromptEnhanceTemplateId.Research,
    nameKey: 'promptEnhanceTemplateResearchName',
    descriptionKey: 'promptEnhanceTemplateResearchDesc',
    instruction: 'This is a research and analysis task. Define the core questions, scope and time range, required evidence and source types, comparison dimensions, how to handle uncertainty or conflicting sources, and the expected deliverable structure (summary, table, recommendations).',
  },
  {
    id: PromptEnhanceTemplateId.Data,
    nameKey: 'promptEnhanceTemplateDataName',
    descriptionKey: 'promptEnhanceTemplateDataDesc',
    instruction: 'This is a data analysis task. State the decision the analysis should support, metric definitions, data scope and time range, dimensions to compare, expected method or rigor, output format (tables, charts, findings, recommendations), and how to treat missing or conflicting data.',
  },
  {
    id: PromptEnhanceTemplateId.Custom,
    nameKey: 'promptEnhanceTemplateCustomName',
    descriptionKey: 'promptEnhanceTemplateCustomDesc',
    instruction: '',
  },
];

const TEMPLATE_IDS: ReadonlySet<string> = new Set(PROMPT_ENHANCE_TEMPLATES.map(item => item.id));
const DEPTH_VALUES: ReadonlySet<string> = new Set(Object.values(PromptEnhanceDepth));
const SEARCH_MODES: ReadonlySet<string> = new Set(Object.values(PromptEnhanceSearchMode));
const LANGUAGES: ReadonlySet<string> = new Set(Object.values(PromptEnhanceOutputLanguage));

const clampText = (value: string, maxChars: number): string => (
  Array.from(value).length > maxChars
    ? Array.from(value).slice(0, maxChars).join('')
    : value
);

export function clampPromptEnhanceInstructions(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.replace(/\r\n?/g, '\n').trim();
  if (!trimmed) return '';
  return clampText(trimmed, PROMPT_ENHANCE_LIMITS.MaxCustomInstructionsChars);
}

export function normalizePromptEnhanceConfig(raw: unknown): PromptEnhanceConfig {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  return {
    enabled: typeof record.enabled === 'boolean'
      ? record.enabled
      : DEFAULT_PROMPT_ENHANCE_CONFIG.enabled,
    template: typeof record.template === 'string' && TEMPLATE_IDS.has(record.template)
      ? record.template as PromptEnhanceTemplateId
      : DEFAULT_PROMPT_ENHANCE_CONFIG.template,
    depth: typeof record.depth === 'string' && DEPTH_VALUES.has(record.depth)
      ? record.depth as PromptEnhanceDepth
      : DEFAULT_PROMPT_ENHANCE_CONFIG.depth,
    searchMode: typeof record.searchMode === 'string' && SEARCH_MODES.has(record.searchMode)
      ? record.searchMode as PromptEnhanceSearchMode
      : DEFAULT_PROMPT_ENHANCE_CONFIG.searchMode,
    language: typeof record.language === 'string' && LANGUAGES.has(record.language)
      ? record.language as PromptEnhanceOutputLanguage
      : DEFAULT_PROMPT_ENHANCE_CONFIG.language,
    customInstructions: clampPromptEnhanceInstructions(record.customInstructions),
  };
}

export function applyPromptEnhanceConfigUpdate(
  current: PromptEnhanceConfig,
  update: unknown,
): PromptEnhanceConfig {
  const base = normalizePromptEnhanceConfig(current);
  if (!update || typeof update !== 'object' || Array.isArray(update)) return base;
  const patch = update as Record<string, unknown>;
  const next: PromptEnhanceConfig = { ...base };
  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
  if (typeof patch.template === 'string' && TEMPLATE_IDS.has(patch.template)) {
    next.template = patch.template as PromptEnhanceTemplateId;
  }
  if (typeof patch.depth === 'string' && DEPTH_VALUES.has(patch.depth)) {
    next.depth = patch.depth as PromptEnhanceDepth;
  }
  if (typeof patch.searchMode === 'string' && SEARCH_MODES.has(patch.searchMode)) {
    next.searchMode = patch.searchMode as PromptEnhanceSearchMode;
  }
  if (typeof patch.language === 'string' && LANGUAGES.has(patch.language)) {
    next.language = patch.language as PromptEnhanceOutputLanguage;
  }
  if (typeof patch.customInstructions === 'string') {
    next.customInstructions = clampPromptEnhanceInstructions(patch.customInstructions);
  }
  return next;
}

export function getPromptEnhanceTemplate(
  id: PromptEnhanceTemplateId | undefined,
): PromptEnhanceTemplateDefinition {
  return PROMPT_ENHANCE_TEMPLATES.find(item => item.id === id)
    ?? PROMPT_ENHANCE_TEMPLATES[0];
}
