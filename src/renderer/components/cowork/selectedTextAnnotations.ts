import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';

export const PENDING_SELECTED_TEXT_ANNOTATION_ID = '__cowork_selected_text_pending__';

export interface AssistantMessageTextSpan {
  node: Text;
  start: number;
  end: number;
}

export interface SelectedTextAnnotationOffsets {
  start: number;
  end: number;
}

const ANNOTATION_EXCLUDED_ANCESTOR_SELECTOR = [
  '[data-cowork-search-exclude="true"]',
  '[data-cowork-selected-text-annotation="true"]',
  '[aria-hidden="true"]',
  'button',
  'script',
  'style',
].join(',');

const isExcludedTextNode = (node: Text, root: HTMLElement): boolean => {
  const parent = node.parentElement;
  if (!parent || !root.contains(parent)) return true;
  return Boolean(parent.closest(ANNOTATION_EXCLUDED_ANCESTOR_SELECTOR));
};

export const collectAssistantMessageTextSpans = (
  root: HTMLElement,
): { text: string; spans: AssistantMessageTextSpan[] } => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const spans: AssistantMessageTextSpan[] = [];
  const chunks: string[] = [];
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || isExcludedTextNode(node, root)) continue;
    const value = node.data;
    if (!value) continue;
    chunks.push(value);
    spans.push({ node, start: offset, end: offset + value.length });
    offset += value.length;
  }
  return { text: chunks.join(''), spans };
};

/** Whitespace-insensitive comparison, because rendered block boundaries drop line breaks. */
export const normalizeSelectedTextForMatch = (value: string): string => (
  value.replace(/\s+/g, '')
);

const buildWhitespaceNormalizedText = (
  value: string,
): { normalized: string; rawIndexByNormalizedIndex: number[] } => {
  let normalized = '';
  const rawIndexByNormalizedIndex: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (/\s/.test(char)) continue;
    normalized += char;
    rawIndexByNormalizedIndex.push(index);
  }
  return { normalized, rawIndexByNormalizedIndex };
};

/** Best-effort resolution of an excerpt's offsets inside projected message text. */
export const resolveSelectedTextAnnotationOffsets = (options: {
  text: string;
  snippetText: string;
  startOffset?: number;
  endOffset?: number;
}): SelectedTextAnnotationOffsets | null => {
  const { text, snippetText, startOffset, endOffset } = options;
  const normalizedSnippet = normalizeSelectedTextForMatch(snippetText);
  if (!normalizedSnippet || !text) return null;

  if (
    typeof startOffset === 'number'
    && typeof endOffset === 'number'
    && Number.isInteger(startOffset)
    && Number.isInteger(endOffset)
    && startOffset >= 0
    && endOffset > startOffset
    && endOffset <= text.length
    && normalizeSelectedTextForMatch(text.slice(startOffset, endOffset)) === normalizedSnippet
  ) {
    return { start: startOffset, end: endOffset };
  }

  const { normalized, rawIndexByNormalizedIndex } = buildWhitespaceNormalizedText(text);
  const matchIndex = normalized.indexOf(normalizedSnippet);
  if (matchIndex < 0) return null;
  const rawStart = rawIndexByNormalizedIndex[matchIndex];
  const rawLastIndex = rawIndexByNormalizedIndex[matchIndex + normalizedSnippet.length - 1];
  if (rawStart === undefined || rawLastIndex === undefined) return null;
  return { start: rawStart, end: rawLastIndex + 1 };
};

const createRangeFromTextOffsets = (
  spans: AssistantMessageTextSpan[],
  start: number,
  end: number,
): Range | null => {
  const startSpan = spans.find(span => start >= span.start && start < span.end);
  const endSpan = spans.find(span => end > span.start && end <= span.end);
  if (!startSpan || !endSpan) return null;
  const range = document.createRange();
  range.setStart(startSpan.node, start - startSpan.start);
  range.setEnd(endSpan.node, end - endSpan.start);
  return range;
};

const resolveBoundaryOffset = (
  spans: AssistantMessageTextSpan[],
  container: Node,
  offset: number,
): number | null => {
  if (container instanceof Text) {
    const span = spans.find(candidate => candidate.node === container);
    if (!span) return null;
    return span.start + Math.max(0, Math.min(offset, span.end - span.start));
  }
  let total = 0;
  for (const span of spans) {
    const nodeRange = document.createRange();
    nodeRange.selectNodeContents(span.node);
    const comparison = nodeRange.comparePoint(container, offset);
    if (comparison === 1) {
      total += span.end - span.start;
      continue;
    }
    if (comparison === 0) {
      if (container === span.node) {
        total += Math.max(0, Math.min(offset, span.end - span.start));
      } else {
        const partial = document.createRange();
        partial.setStart(span.node, 0);
        partial.setEnd(container, offset);
        total += partial.toString().length;
      }
    }
    break;
  }
  return total;
};

export const getSelectionTextOffsets = (
  root: HTMLElement,
  range: Range,
): SelectedTextAnnotationOffsets | null => {
  const { spans } = collectAssistantMessageTextSpans(root);
  const start = resolveBoundaryOffset(spans, range.startContainer, range.startOffset);
  const end = resolveBoundaryOffset(spans, range.endContainer, range.endOffset);
  if (start === null || end === null || end <= start) return null;
  return { start, end };
};

export const resolveSelectedTextAnnotationRange = (
  root: HTMLElement,
  snippet: CoworkSelectedTextSnippet,
): Range | null => {
  const { text, spans } = collectAssistantMessageTextSpans(root);
  const offsets = resolveSelectedTextAnnotationOffsets({
    text,
    snippetText: snippet.text,
    startOffset: snippet.startOffset,
    endOffset: snippet.endOffset,
  });
  if (!offsets) return null;
  return createRangeFromTextOffsets(spans, offsets.start, offsets.end);
};


