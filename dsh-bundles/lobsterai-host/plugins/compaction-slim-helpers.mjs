/**
 * @lobsterai/dsh-bundle — Model-free "slim" pass helpers for context compaction.
 *
 * A lossless-tier intermediate rung between doing nothing and LLM summary
 * compaction: when surface pressure approaches the compaction threshold, older
 * tool results (outside the recent-node window) have their middle text trimmed
 * to a head + marker + tail and older media blocks replaced with a short text
 * placeholder. The rewrite is model-free, replayable (same emission protocol as
 * DSH's ToolResultPruner: `compaction/prune` price event + `tool/result`
 * replacement with a `surfaceOp` replace), and strictly shrinks content.
 *
 * Pure functions with no `@deepseek-ai/*` imports so Vitest can test them.
 */

export const SLIM_DEFAULTS = Object.freeze({
  /** Fraction of the compaction thresholdTokens where the model-free pass may start. */
  pressureRatio: 0.7,
  /** Most recent surface nodes that are never slimmed. */
  keepRecentNodes: 8,
  /** Tool-result text (Unicode code points) above this budget gets trimmed. */
  textChars: 2400,
  /** Head kept from trimmed text. */
  headChars: 1200,
  /** Tail kept from trimmed text. */
  tailChars: 300,
  /** Cap on tool results rewritten per pass. */
  maxCandidates: 24,
});

/**
 * Resolve and clamp optional overrides for the slim pass.
 * @param {Record<string, unknown>} [overrides]
 */
export function resolveSlimOptions(overrides = {}) {
  const record = overrides && typeof overrides === 'object' ? overrides : {};
  const number = (value, fallback, min, max, integer = false) => {
    const numeric = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    const clamped = Math.min(max, Math.max(min, integer ? Math.round(numeric) : numeric));
    return clamped;
  };
  const textChars = number(record.textChars, SLIM_DEFAULTS.textChars, 200, 200_000, true);
  let headChars = number(record.headChars, SLIM_DEFAULTS.headChars, 0, textChars - 1, true);
  let tailChars = number(record.tailChars, SLIM_DEFAULTS.tailChars, 0, textChars - 1, true);
  if (headChars + tailChars > textChars - 1) {
    const scale = (textChars - 1) / (headChars + tailChars);
    headChars = Math.floor(headChars * scale);
    tailChars = Math.max(0, textChars - 1 - headChars);
  }
  return {
    pressureRatio: number(record.pressureRatio, SLIM_DEFAULTS.pressureRatio, 0.1, 1),
    keepRecentNodes: number(record.keepRecentNodes, SLIM_DEFAULTS.keepRecentNodes, 0, 1000, true),
    textChars,
    headChars,
    tailChars,
    maxCandidates: number(record.maxCandidates, SLIM_DEFAULTS.maxCandidates, 1, 500, true),
  };
}

/**
 * Measure a tool result's text and non-text block counts.
 * @param {unknown} content
 * @returns {{ textChars: number, mediaBlocks: number }}
 */
export function measureToolResultContent(content) {
  const blocks = Array.isArray(content) ? content : [];
  let textChars = 0;
  let mediaBlocks = 0;
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      textChars += Array.from(block.text).length;
    } else if (typeof block.type === 'string' && block.type.length > 0) {
      mediaBlocks += 1;
    }
  }
  return { textChars, mediaBlocks };
}

/**
 * Pick the older tool-result surface entries worth slimming.
 *
 * @param {Array<{ seq: number, kind: 'tool-result' | 'other' | string, textChars?: number, mediaBlocks?: number }>} entries
 *   Surface entries in surface order (one per surface node).
 * @param {Record<string, unknown>} [options]
 * @returns {Array<{ seq: number, trimText: boolean, stripMedia: boolean }>}
 */
export function selectSlimCandidates(entries, options = {}) {
  const opts = resolveSlimOptions(options);
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const keepFrom = Math.max(0, entries.length - opts.keepRecentNodes);
  const candidates = [];
  for (let index = 0; index < keepFrom && candidates.length < opts.maxCandidates; index += 1) {
    const entry = entries[index];
    if (!entry || entry.kind !== 'tool-result') continue;
    const trimText = (entry.textChars ?? 0) > opts.textChars;
    const stripMedia = (entry.mediaBlocks ?? 0) > 0;
    if (!trimText && !stripMedia) continue;
    candidates.push({ seq: entry.seq, trimText, stripMedia });
  }
  return candidates;
}

/** Marker inserted where the trimmed middle used to be. */
export function slimMarker(removedChars) {
  return `\n…[${removedChars} chars of older tool output omitted to save context; re-read the file or re-run the tool if needed]…\n`;
}

function mediaPlaceholder(type) {
  return `[older ${type || 'media'} omitted to save context]`;
}

/**
 * Apply one candidate's slim transformation to a tool result's content blocks.
 * Returns null when nothing actually shrinks.
 *
 * @param {readonly Record<string, unknown>[]} content
 * @param {{ trimText?: boolean, stripMedia?: boolean }} candidate
 * @param {Record<string, unknown>} [options]
 * @returns {Array<Record<string, unknown>> | null}
 */
export function rewriteToolResultContent(content, candidate, options = {}) {
  if (!Array.isArray(content) || !candidate) return null;
  const opts = resolveSlimOptions(options);
  let changed = false;

  /** @type {Array<{ kind: 'text', block: Record<string, unknown>, points: string[] } | { kind: 'other', block: Record<string, unknown> }>} */
  const pieces = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      pieces.push({ kind: 'text', block, points: Array.from(block.text) });
    } else if (typeof block.type === 'string' && block.type.length > 0) {
      if (candidate.stripMedia) {
        pieces.push({ kind: 'other', block: { type: 'text', text: mediaPlaceholder(block.type) } });
        changed = true;
      } else {
        pieces.push({ kind: 'other', block });
      }
    } else {
      pieces.push({ kind: 'other', block });
    }
  }

  const totalChars = pieces.reduce((sum, piece) => sum + (piece.kind === 'text' ? piece.points.length : 0), 0);

  if (candidate.trimText && totalChars > opts.textChars) {
    const headEnd = Math.min(opts.headChars, totalChars);
    const tailStart = Math.max(headEnd, totalChars - opts.tailChars);
    const removedChars = Math.max(0, tailStart - headEnd);
    if (removedChars > 0) {
      /** @type {Array<Record<string, unknown>>} */
      const output = [];
      let offset = 0;
      let markerEmitted = false;
      const emitMarker = () => {
        if (markerEmitted) return;
        markerEmitted = true;
        output.push({ type: 'text', text: slimMarker(removedChars) });
      };
      for (const piece of pieces) {
        if (piece.kind !== 'text') {
          output.push(piece.block);
          continue;
        }
        const { block, points } = piece;
        const start = offset;
        const end = offset + points.length;
        offset = end;

        const headTake = Math.max(0, Math.min(points.length, headEnd - start));
        if (headTake > 0) {
          const headPart = points.slice(0, headTake).join('');
          output.push(headPart === block.text ? block : { ...block, text: headPart });
        }
        if (!markerEmitted && end >= headEnd && start < tailStart) emitMarker();
        const tailLocalStart = Math.max(0, tailStart - start);
        if (tailLocalStart < points.length) {
          emitMarker();
          const tailPart = points.slice(tailLocalStart).join('');
          if (tailPart) output.push({ ...block, text: tailPart });
        }
      }
      if (!markerEmitted) emitMarker();
      pieces.length = 0;
      for (const block of output) pieces.push({ kind: 'other', block });
      changed = true;
    }
  }

  return changed ? pieces.map(piece => piece.block) : null;
}
