import {
  clampPromptEnhanceInstructions,
  getPromptEnhanceTemplate,
  type PromptEnhanceConfig,
  PromptEnhanceDepth,
} from './config';
import {
  PROMPT_ENHANCE_LIMITS,
  PromptEnhanceErrorCode,
  PromptEnhanceLanguage,
  PromptEnhanceStage,
  PromptEnhanceTaskType,
  type PromptEnhanceWarning,
} from './constants';

export interface PromptEnhanceContext {
  language?: PromptEnhanceLanguage;
  workingDirectory?: string;
  attachmentNames?: string[];
  agentName?: string;
}

export interface PromptEnhanceRequest {
  requestId: string;
  text: string;
  context?: PromptEnhanceContext;
}

export interface PromptEnhanceAnalysis {
  intent: string;
  taskType: string;
  deliverable: string;
  audience: string;
  assumptions: string[];
  missing: string[];
  needsSearch: boolean;
  searchQueries: string[];
}

export interface PromptEnhanceSource {
  title: string;
  url: string;
  snippet?: string;
}

export interface PromptEnhanceEvent {
  requestId: string;
  stage: PromptEnhanceStage;
  analysis?: PromptEnhanceAnalysis;
  sources?: PromptEnhanceSource[];
  searched?: boolean;
  delta?: string;
}

export type PromptEnhanceResult =
  | {
      success: true;
      prompt: string;
      analysis: PromptEnhanceAnalysis;
      sources: PromptEnhanceSource[];
      searched: boolean;
      warnings: PromptEnhanceWarning[];
    }
  | {
      success: false;
      errorCode: PromptEnhanceErrorCode;
      error: string;
    };

export interface PromptEnhancePromptPayload {
  system: string;
  user: string;
}

const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const LATIN_LETTER_RE = /[A-Za-z]/;
const URL_RE = /https?:\/\/\S+/i;
const QUOTES_WRAP_RE = /^(["'`“‘])([\s\S]*)(["'`”’])$/;
const CODE_FENCE_RE = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```$/;
const LEADING_LABEL_RE = /^(?:优化后的提示词|增强后的提示词|完善后的提示词|提示词|enhanced prompt|optimized prompt|improved prompt|rewritten prompt|final prompt|prompt)\s*[:：]\s*/i;
const STRONG_RECENCY_RE = /(最新|实时|今日|今天|新闻|天气|股价|汇率|票价|价格|售价|报价|赛程|比分|官网|新版本|最新版|发布会|涨价|降价|多少钱|latest|right now|news|weather|price|release|version|schedule)/i;
const QUERY_FILLER_RE = /(帮我|请帮我|我想|想给|想买|给我|请问|查一下|看一下|找一下|推荐一下|有什么|怎么样|怎么|如何|为什么|不知道|感觉|吗|呢|吧|啊)/g;
const QUERY_PUNCT_RE = /[，。！？、,.!?；;：:]/g;
const VALID_TASK_TYPES: ReadonlySet<string> = new Set(Object.values(PromptEnhanceTaskType));

const asTrimmedString = (value: unknown): string => (
  typeof value === 'string' ? value.trim() : ''
);

const clampText = (value: string, maxChars: number): string => (
  Array.from(value).length > maxChars
    ? Array.from(value).slice(0, maxChars).join('').trimEnd()
    : value
);

const toStringArray = (value: unknown, maxItems: number, maxChars: number): string[] => {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const clamped = clampText(trimmed, maxChars);
    if (!result.some(existing => existing.toLowerCase() === clamped.toLowerCase())) {
      result.push(clamped);
    }
    if (result.length >= maxItems) break;
  }
  return result;
};

export function detectPromptEnhanceLanguage(
  text: string,
  fallback: PromptEnhanceLanguage = PromptEnhanceLanguage.Zh,
): PromptEnhanceLanguage {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  if (CJK_CHAR_RE.test(trimmed)) return PromptEnhanceLanguage.Zh;
  if (LATIN_LETTER_RE.test(trimmed)) return PromptEnhanceLanguage.En;
  return fallback;
}

export function resolveEnhanceLanguage(
  text: string,
  preferred?: PromptEnhanceLanguage,
): PromptEnhanceLanguage {
  const fallback = preferred === PromptEnhanceLanguage.En
    ? PromptEnhanceLanguage.En
    : PromptEnhanceLanguage.Zh;
  return detectPromptEnhanceLanguage(text, fallback);
}

/** Thin out the raw draft for the model; an empty result means there is nothing to enhance. */
export function normalizeEnhanceInput(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.replace(/\r\n?/g, '\n').trim();
  if (!trimmed) return '';
  return clampText(trimmed, PROMPT_ENHANCE_LIMITS.MaxInputChars);
}

export function normalizeEnhanceContext(context: PromptEnhanceContext | undefined): PromptEnhanceContext {
  if (!context || typeof context !== 'object') return {};
  const result: PromptEnhanceContext = {};
  if (context.language === PromptEnhanceLanguage.Zh || context.language === PromptEnhanceLanguage.En) {
    result.language = context.language;
  }
  const workingDirectory = asTrimmedString(context.workingDirectory);
  if (workingDirectory) {
    const segments = workingDirectory.split(/[\\/]+/).filter(Boolean);
    result.workingDirectory = clampText(segments[segments.length - 1] ?? workingDirectory, 80);
  }
  const attachmentNames = toStringArray(context.attachmentNames, 12, 120);
  if (attachmentNames.length > 0) result.attachmentNames = attachmentNames;
  const agentName = asTrimmedString(context.agentName);
  if (agentName) result.agentName = clampText(agentName, 60);
  return result;
}

export function formatEnhanceContext(
  context: PromptEnhanceContext | undefined,
  language: PromptEnhanceLanguage,
): string {
  const normalized = normalizeEnhanceContext(context);
  const parts: string[] = [];
  if (normalized.workingDirectory) {
    parts.push(language === PromptEnhanceLanguage.En
      ? `Working folder: ${normalized.workingDirectory}`
      : `工作目录：${normalized.workingDirectory}`);
  }
  if (normalized.attachmentNames?.length) {
    parts.push(language === PromptEnhanceLanguage.En
      ? `Attachments: ${normalized.attachmentNames.join(', ')}`
      : `附件：${normalized.attachmentNames.join('、')}`);
  }
  if (normalized.agentName) {
    parts.push(language === PromptEnhanceLanguage.En
      ? `Current assistant: ${normalized.agentName}`
      : `当前助手：${normalized.agentName}`);
  }
  return clampText(parts.join('；'), PROMPT_ENHANCE_LIMITS.MaxContextChars);
}

/**
 * Strong recency cues force a search only when the model could not judge
 * (analysis failed) or explicitly said no search while the text clearly asks
 * for live information. Inputs that already carry a URL are left alone.
 */
export function shouldForceSearch(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || URL_RE.test(trimmed)) return false;
  return STRONG_RECENCY_RE.test(trimmed);
}

export function sanitizeSearchQueries(
  queries: unknown,
  maxQueries: number = PROMPT_ENHANCE_LIMITS.MaxSearchQueries,
): string[] {
  if (!Array.isArray(queries)) return [];
  const result: string[] = [];
  for (const item of queries) {
    if (typeof item !== 'string') continue;
    let query = item.replace(/\s+/g, ' ').trim();
    const quoted = query.match(QUOTES_WRAP_RE);
    if (quoted) query = quoted[2].trim();
    query = query
      .replace(/^\s*(?:[-*•]|\d+\s*[.、)]|[（(]\d+[)）])\s*/, '')
      .replace(/^["'“”]+|["'“”]+$/g, '')
      .trim();
    if (!query) continue;
    query = clampText(query, PROMPT_ENHANCE_LIMITS.MaxSearchQueryChars);
    if (!result.some(existing => existing.toLowerCase() === query.toLowerCase())) {
      result.push(query);
    }
    if (result.length >= maxQueries) break;
  }
  return result;
}

/**
 * Drop "queries" that are just the user's sentence copied back (a common
 * failure mode when the model decides a chatty request needs search).
 * A real keyword query is shorter than the request and not contained in it.
 */
export function dropEchoSearchQueries(queries: string[], text: string): string[] {
  const normalizedText = text.replace(/\s+/g, '').toLowerCase();
  if (!normalizedText) return queries;
  return queries.filter((query) => {
    const normalizedQuery = query.replace(/\s+/g, '').toLowerCase();
    if (!normalizedQuery) return false;
    if (normalizedQuery === normalizedText) return false;
    if (normalizedQuery.length > 48) return false;
    if (normalizedQuery.length >= 6 && normalizedQuery.length / normalizedText.length > 0.7
      && normalizedText.includes(normalizedQuery)) return false;
    return true;
  });
}

export function buildFallbackSearchQuery(text: string): string {
  return text
    .replace(QUERY_FILLER_RE, ' ')
    .replace(QUERY_PUNCT_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^请\s*/, '')
    .trim()
    .slice(0, 60);
}

export function createFallbackAnalysis(text: string): PromptEnhanceAnalysis {
  const fallbackQuery = buildFallbackSearchQuery(text);
  const needsSearch = Boolean(fallbackQuery) && shouldForceSearch(text);
  return {
    intent: '',
    taskType: PromptEnhanceTaskType.Other,
    deliverable: '',
    audience: '',
    assumptions: [],
    missing: [],
    needsSearch,
    searchQueries: needsSearch ? [fallbackQuery] : [],
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidates: string[] = [];
  const fence = trimmed.match(CODE_FENCE_RE);
  if (fence) candidates.push(fence[1].trim());
  candidates.push(trimmed);
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

export function parseAnalysisOutput(raw: string): PromptEnhanceAnalysis | null {
  const obj = extractJsonObject(raw);
  if (!obj) return null;
  const hasSignal = typeof obj.intent === 'string'
    || typeof obj.needsSearch === 'boolean'
    || Array.isArray(obj.assumptions)
    || Array.isArray(obj.searchQueries);
  if (!hasSignal) return null;

  const taskTypeRaw = asTrimmedString(obj.taskType).toLowerCase();
  const assumptions = toStringArray(obj.assumptions, PROMPT_ENHANCE_LIMITS.MaxAssumptions, 220);
  const needsSearch = obj.needsSearch === true;
  const searchQueries = needsSearch
    ? sanitizeSearchQueries(obj.searchQueries, PROMPT_ENHANCE_LIMITS.MaxSearchQueries)
    : [];

  return {
    intent: clampText(asTrimmedString(obj.intent), 320),
    taskType: VALID_TASK_TYPES.has(taskTypeRaw) ? taskTypeRaw : PromptEnhanceTaskType.Other,
    deliverable: clampText(asTrimmedString(obj.deliverable), 240),
    audience: clampText(asTrimmedString(obj.audience), 160),
    assumptions,
    missing: toStringArray(obj.missing, PROMPT_ENHANCE_LIMITS.MaxMissing, 180),
    needsSearch,
    searchQueries,
  };
}

export function buildAnalysisPrompt(input: {
  text: string;
  language: PromptEnhanceLanguage;
  now: string;
  contextText: string;
}): PromptEnhancePromptPayload {
  const system = [
    'You are the intent analyst inside a desktop AI assistant. A user typed a rough, possibly fragmentary request. Your job is NOT to answer it and NOT to rewrite it yet — understand what the user is really trying to accomplish and whether live web research is needed before a strong prompt can be written.',
    '',
    'Return ONLY one JSON object with exactly this shape:',
    '{',
    '  "intent": string,',
    '  "taskType": "research" | "writing" | "coding" | "data" | "document" | "slide" | "image" | "video" | "planning" | "learning" | "business" | "life" | "other",',
    '  "deliverable": string,',
    '  "audience": string,',
    '  "assumptions": string[],',
    '  "missing": string[],',
    '  "needsSearch": boolean,',
    '  "searchQueries": string[]',
    '}',
    '',
    'Field rules:',
    '- intent: one concrete sentence — what the user truly wants and why. Be charitable: infer the likely real scenario from the fragments instead of restating their words.',
    '- deliverable: the concrete artifact or answer the user expects (e.g. a 10-slide deck, a comparison table, a fixed function).',
    '- audience: who will consume the result; use an empty string if the input gives no hint.',
    '- assumptions: up to 3 sensible default assumptions needed to fill critical gaps (audience, scope, format, tone, depth, time range, platform). Never invent private facts about the user (name, company, budget) — put uncertain defaults here instead.',
    '- missing: up to 3 pieces of information that would most change the outcome if the user answered.',
    '- needsSearch: true ONLY if the deliverable depends on current or external facts the user did not supply — latest news, releases, versions, prices, policies, events, weather, schedules, product comparisons, recommendations, people/companies/organisations, or real-time data. false for personal summaries, rewrites, plans, coding, design or analysis built from the user\'s own experience/material, even if a year or a deadline is mentioned.',
    '- searchQueries: 0–3 plain keyword queries a search engine can handle (no quotes, no operators), each covering a different angle; include the year when recency matters. Write short keyword phrases (roughly 2–8 words / 4–15 Chinese characters) — never copy the user\'s sentence or conversational filler such as "帮我" / "I want". Empty array when needsSearch is false.',
    '- If the request is already clear and specific, keep intent faithful and leave assumptions minimal.',
    '- Write every JSON string value in the same language as the user message.',
    '- Output raw JSON only: no markdown fences, no commentary.',
  ].join('\n');

  const user = [
    `Current date: ${input.now}`,
    `Output language: ${input.language === PromptEnhanceLanguage.En ? 'English' : 'Chinese (Simplified)'}`,
    input.contextText ? `Environment: ${input.contextText}` : '',
    '',
    'User message:',
    input.text,
  ].filter(line => line !== '').join('\n');

  return { system, user };
}

export function dedupeSources(
  input: Array<Partial<PromptEnhanceSource> | undefined | null>,
  maxSources: number = PROMPT_ENHANCE_LIMITS.MaxSources,
): PromptEnhanceSource[] {
  const byUrl = new Map<string, PromptEnhanceSource>();
  for (const item of input) {
    if (!item || typeof item.url !== 'string') continue;
    const url = item.url.trim();
    if (!/^https?:\/\//i.test(url)) continue;
    const existing = byUrl.get(url);
    const title = clampText(asTrimmedString(item.title), 160)
      || existing?.title
      || (() => {
        try {
          return new URL(url).hostname;
        } catch {
          return url;
        }
      })();
    const snippetRaw = asTrimmedString(item.snippet);
    const snippet = snippetRaw ? clampText(snippetRaw, PROMPT_ENHANCE_LIMITS.MaxSnippetChars) : undefined;
    if (!existing) {
      byUrl.set(url, snippet ? { title, url, snippet } : { title, url });
    } else if (!existing.snippet && snippet) {
      byUrl.set(url, { ...existing, title: existing.title || title, snippet });
    }
    if (byUrl.size >= maxSources) break;
  }
  return Array.from(byUrl.values());
}

export function formatWebContext(sources: PromptEnhanceSource[], searchAttempted: boolean, language: PromptEnhanceLanguage): string {
  if (sources.length === 0) {
    if (!searchAttempted) {
      return language === PromptEnhanceLanguage.En
        ? '(No web research was performed for this request.)'
        : '（本次未进行联网检索。）';
    }
    return language === PromptEnhanceLanguage.En
      ? '(Web research returned no usable results. Tell the receiving assistant to verify time-sensitive facts instead of guessing.)'
      : '（本次联网检索未获取到可用结果，请在提示词中提醒对时效性信息进行核实，不要臆测。）';
  }
  const blocks: string[] = [];
  let used = 0;
  for (let i = 0; i < sources.length; i += 1) {
    const source = sources[i];
    const snippetLine = source.snippet ? `\nSnippet: ${source.snippet}` : '';
    const block = `[${i + 1}] ${source.title}\nURL: ${source.url}${snippetLine}`;
    if (used + block.length > PROMPT_ENHANCE_LIMITS.MaxWebContextChars && blocks.length > 0) break;
    blocks.push(block);
    used += block.length + 2;
  }
  return blocks.join('\n\n');
}

export function buildSynthesisPrompt(input: {
  text: string;
  analysis: PromptEnhanceAnalysis;
  sources: PromptEnhanceSource[];
  searchAttempted: boolean;
  language: PromptEnhanceLanguage;
  now: string;
  contextText: string;
  config?: Partial<Pick<PromptEnhanceConfig, 'template' | 'depth' | 'customInstructions'>>;
}): PromptEnhancePromptPayload {
  const isEn = input.language === PromptEnhanceLanguage.En;
  const depth = input.config?.depth ?? PromptEnhanceDepth.Balanced;
  const lengthRule = depth === PromptEnhanceDepth.Concise
    ? '7. Stay very lean: roughly 80–250 English words (or 150–450 Chinese characters). Keep only the essentials in at most 4 short sections. No filler, no role-play preamble, no meta-commentary.'
    : depth === PromptEnhanceDepth.Detailed
      ? '7. Be thorough: roughly 500–900 English words (or 800–1500 Chinese characters) when the task warrants it, covering edge cases, acceptance criteria and concrete examples. Never pad with filler or meta-commentary.'
      : '7. Stay lean: roughly 150–600 words (or 300–900 Chinese characters) depending on complexity. No filler, no role-play preamble, no meta-commentary.';
  const template = getPromptEnhanceTemplate(input.config?.template);
  const customInstructions = clampPromptEnhanceInstructions(input.config?.customInstructions);
  const systemLines = [
    `You are a senior prompt engineer and a thoughtful assistant. You are given a user's rough request, a short analysis of their intent, optional web research, and the current date. Write ONE final prompt, in the output language requested below, that the user can send directly to a capable AI assistant to get the result they actually wanted.`,
    '',
    'Your prompt must:',
    '1. Preserve the user\'s real intent and every concrete detail they gave (names, numbers, quotes, constraints, language). Never change or drop them.',
    '2. State the task clearly and concretely: what to produce, for whom, why, and what a great result looks like.',
    '3. Fill only the gaps that matter, using sensible defaults, and make those defaults explicit in a short "补充约定" / "Assumptions" section (at most 3 concise bullets) so the user can correct them. Never invent private facts about the user.',
    '4. For time-sensitive or external facts, incorporate the research notes below as ground truth with source links inline and mention the research date. If research is missing, empty or conflicting, tell the receiving assistant to verify or ask instead of fabricating.',
    '5. Organize with a clear, task-appropriate structure using short Markdown headings — e.g. 任务目标 / 背景与已知信息 / 具体要求 / 输出格式 / 质量标准 / 参考资料 (or Goal / Context / Requirements / Output format / Quality bar / References). Skip sections that do not apply. Do not pad.',
    '6. Specify the output format precisely: structure, length, language, tone, tables/lists/code, and what to avoid.',
    lengthRule,
    '8. Do NOT mention the user\'s raw prompt, the analysis, or "this enhanced prompt". Write it as the user would send it.',
    '9. Do not add unrelated requirements the user never implied: no extra deliverables, invented deadlines, or invented personal data.',
    '10. If the request is already crisp and specific, refine it lightly instead of inflating it.',
  ];
  if (template.instruction.trim()) {
    systemLines.push(
      '',
      'Template guidance (apply it where relevant to this task):',
      template.instruction.trim(),
    );
  }
  if (customInstructions) {
    systemLines.push(
      '',
      'Additional user instructions (follow these unless they conflict with the rules above):',
      customInstructions,
    );
  }
  systemLines.push(
    '',
    'Output only the final prompt text in Markdown. No code fences, no surrounding quotes, no explanations.',
  );
  const system = systemLines.join('\n');

  const analysisSummary = JSON.stringify({
    intent: input.analysis.intent,
    taskType: input.analysis.taskType,
    deliverable: input.analysis.deliverable,
    audience: input.analysis.audience,
    assumptions: input.analysis.assumptions,
    missing: input.analysis.missing,
  }, null, 2);

  const user = [
    `Current date: ${input.now}`,
    `Output language: ${isEn ? 'English' : 'Chinese (Simplified)'}`,
    input.contextText ? `Environment: ${input.contextText}` : '',
    '',
    '=== User\'s original request ===',
    input.text,
    '',
    '=== Intent analysis (use it, do not copy it verbatim) ===',
    analysisSummary,
    '',
    '=== Web research notes (may be incomplete; cite sources that you rely on) ===',
    formatWebContext(input.sources, input.searchAttempted, input.language),
  ].filter(line => line !== '').join('\n');

  return { system, user };
}

export function normalizeEnhancedPrompt(raw: string): string {
  let text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return '';
  const fence = text.match(CODE_FENCE_RE);
  if (fence) text = fence[1].trim();
  text = text.replace(LEADING_LABEL_RE, '').trim();
  const quoted = text.match(/^"([\s\S]*)"$/);
  if (quoted && !quoted[1].includes('"')) text = quoted[1].trim();
  text = text.replace(/\n{3,}/g, '\n\n');
  return clampText(text, PROMPT_ENHANCE_LIMITS.MaxPromptChars);
}
