/**
 * Tracks which parts of a composer draft were written by the AI prompt
 * enhancer. The enhancer may only rewrite user-authored text, so repeated
 * clicks on the "AI prompt" button never feed AI output back into the model.
 */

export interface TextRange {
  start: number;
  end: number;
}

export interface PromptEnhanceSource {
  /** Text sent to the enhancer: only the user-authored part of the draft. */
  text: string;
  /** Non-AI, non-whitespace spans inside the current draft. */
  spans: TextRange[];
  hasUserContent: boolean;
}

export interface PromptDraftEnhancement {
  text: string;
  aiRanges: TextRange[];
}

export interface PromptDraftProvenance {
  text: string;
  aiRanges: TextRange[];
}

const WHITESPACE_RE = /\s/;

export function normalizeAiRanges(ranges: readonly TextRange[], textLength: number): TextRange[] {
  const sorted = ranges
    .map(range => ({
      start: Math.max(0, Math.min(range.start, textLength)),
      end: Math.max(0, Math.min(range.end, textLength)),
    }))
    .filter(range => range.end > range.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: TextRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

const trimSpan = (text: string, span: TextRange): TextRange | null => {
  let { start, end } = span;
  while (start < end && WHITESPACE_RE.test(text[start])) start += 1;
  while (end > start && WHITESPACE_RE.test(text[end - 1])) end -= 1;
  return end > start ? { start, end } : null;
};

export function getUserContentSpans(
  text: string,
  aiRanges: readonly TextRange[],
): TextRange[] {
  const ranges = normalizeAiRanges(aiRanges, text.length);
  const spans: TextRange[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) {
      spans.push({ start: cursor, end: range.start });
    }
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < text.length) {
    spans.push({ start: cursor, end: text.length });
  }
  return spans
    .map(span => trimSpan(text, span))
    .filter((span): span is TextRange => span !== null);
}

/**
 * Resolves what the enhancer should receive. When the draft has no AI ranges
 * the whole text is user-authored (and kept verbatim). When AI output is
 * present, only the remaining user-authored spans are sent.
 */
export function resolvePromptEnhanceSource(
  text: string,
  aiRanges: readonly TextRange[],
): PromptEnhanceSource {
  if (!text.trim()) {
    return { text: '', spans: [], hasUserContent: false };
  }
  const ranges = normalizeAiRanges(aiRanges, text.length);
  if (ranges.length === 0) {
    return {
      text,
      spans: [{ start: 0, end: text.length }],
      hasUserContent: true,
    };
  }
  const spans = getUserContentSpans(text, ranges);
  const sourceText = spans.map(span => text.slice(span.start, span.end)).join('\n\n');
  return {
    text: sourceText,
    spans,
    hasUserContent: sourceText.trim().length > 0,
  };
}

/**
 * Maps AI-owned ranges across a user edit. Unchanged AI text keeps its tags;
 * inserted or replaced characters become user-authored.
 */
export function updateAiRangesForEdit(
  previousText: string,
  nextText: string,
  aiRanges: readonly TextRange[],
): TextRange[] {
  const previousLength = previousText.length;
  const nextLength = nextText.length;
  const ranges = normalizeAiRanges(aiRanges, previousLength);
  if (ranges.length === 0) return [];
  if (previousText === nextText) return ranges;

  let prefix = 0;
  const maxPrefix = Math.min(previousLength, nextLength);
  while (prefix < maxPrefix && previousText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix += 1;
  }

  let suffix = 0;
  const maxSuffix = Math.min(previousLength, nextLength) - prefix;
  while (
    suffix < maxSuffix
    && previousText.charCodeAt(previousLength - 1 - suffix) === nextText.charCodeAt(nextLength - 1 - suffix)
  ) {
    suffix += 1;
  }

  const changeStart = prefix;
  const changeEnd = previousLength - suffix;
  const delta = nextLength - previousLength;
  const next: TextRange[] = [];

  for (const range of ranges) {
    if (range.end <= changeStart) {
      next.push(range);
    } else if (range.start >= changeEnd) {
      next.push({ start: range.start + delta, end: range.end + delta });
    } else {
      if (range.start < changeStart) {
        next.push({ start: range.start, end: changeStart });
      }
      if (range.end > changeEnd) {
        next.push({ start: changeEnd + delta, end: range.end + delta });
      }
    }
  }

  return normalizeAiRanges(next, nextLength);
}

/**
 * Writes an enhancer result back into the draft: the output replaces only the
 * user-authored spans and is then marked as AI-owned. Preserved AI spans stay
 * untouched. With no AI spans the whole draft is replaced, matching the
 * original behavior.
 */
export function buildAiReplacedDraft(
  baseText: string,
  baseAiRanges: readonly TextRange[],
  replacement: string,
): PromptDraftEnhancement {
  const ranges = normalizeAiRanges(baseAiRanges, baseText.length);
  if (ranges.length === 0) {
    return {
      text: replacement,
      aiRanges: replacement ? [{ start: 0, end: replacement.length }] : [],
    };
  }

  const spans = getUserContentSpans(baseText, ranges);
  if (spans.length === 0) {
    return { text: baseText, aiRanges: ranges };
  }

  const edits = spans.map((span, index) => ({
    start: span.start,
    end: span.end,
    insert: index === 0 ? replacement : '',
  }));

  let text = '';
  let cursor = 0;
  for (const edit of edits) {
    text += baseText.slice(cursor, edit.start) + edit.insert;
    cursor = edit.end;
  }
  text += baseText.slice(cursor);

  const shiftAt = (offset: number): number => edits.reduce((shift, edit) => (
    edit.end <= offset ? shift + edit.insert.length - (edit.end - edit.start) : shift
  ), 0);

  const nextAiRanges = ranges.map(range => ({
    start: range.start + shiftAt(range.start),
    end: range.end + shiftAt(range.end),
  }));

  if (replacement) {
    const insertStart = edits[0].start + shiftAt(edits[0].start);
    nextAiRanges.push({ start: insertStart, end: insertStart + replacement.length });
  }

  return {
    text,
    aiRanges: normalizeAiRanges(nextAiRanges, text.length),
  };
}

// Survives composer remounts (home/session views) for the lifetime of the app.
const draftProvenanceCache = new Map<string, PromptDraftProvenance>();

export function loadPromptDraftAiRanges(draftKey: string, text: string): TextRange[] {
  const cached = draftProvenanceCache.get(draftKey);
  if (!cached || cached.text !== text) return [];
  return normalizeAiRanges(cached.aiRanges, text.length);
}

export function savePromptDraftAiRanges(
  draftKey: string,
  text: string,
  aiRanges: readonly TextRange[],
): void {
  const normalized = normalizeAiRanges(aiRanges, text.length);
  if (normalized.length === 0 || !text) {
    draftProvenanceCache.delete(draftKey);
    return;
  }
  draftProvenanceCache.set(draftKey, { text, aiRanges: normalized });
}

export function clearPromptDraftAiRanges(draftKey: string): void {
  draftProvenanceCache.delete(draftKey);
}
