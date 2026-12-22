/**
 * @lobsterai/dsh-bundle — Repeated-line folding for shell tool output.
 *
 * Shell commands sometimes print the same line many times (a non-terminating
 * PowerShell error inside a loop, retries, repeated log lines), flooding the
 * result panel and the model context. This helper folds only runs of
 * consecutive identical non-blank lines, keeping the first line verbatim plus
 * a single annotation line carrying the run length.
 *
 * It is applied only to shell/background-output tools (never to `read`,
 * `grep`, ...), so file content shown to the model is never altered.
 */

export const OUTPUT_DEDUPE_DEFAULTS = Object.freeze({
  minRun: 3,
  maxInputChars: 512 * 1024,
});

/** Tool names whose text output may be folded (shell execution / job output). */
export const FOLDABLE_OUTPUT_TOOLS = Object.freeze([
  'bash',
  'pwsh',
  'shell',
  'exec',
  'terminal_exec',
  'job_output',
]);

const FOLDABLE_TOOL_SET = new Set(FOLDABLE_OUTPUT_TOOLS);

/** @param {unknown} toolName */
export function shouldFoldToolOutput(toolName) {
  return typeof toolName === 'string' && FOLDABLE_TOOL_SET.has(toolName);
}

/**
 * Fold runs of consecutive identical non-blank lines in one text output.
 *
 * @param {unknown} text
 * @param {{ minRun?: number, maxInputChars?: number }} [options]
 * @returns {{ text: string, changed: boolean, runs: number, linesRemoved: number }}
 */
export function foldRepeatedLines(text, options = {}) {
  if (typeof text !== 'string' || text.length === 0) {
    return { text: typeof text === 'string' ? text : '', changed: false, runs: 0, linesRemoved: 0 };
  }
  const minRun = Number.isInteger(options.minRun) && options.minRun >= 2
    ? options.minRun
    : OUTPUT_DEDUPE_DEFAULTS.minRun;
  const maxInputChars = Number.isFinite(options.maxInputChars) && options.maxInputChars > 0
    ? options.maxInputChars
    : OUTPUT_DEDUPE_DEFAULTS.maxInputChars;
  if (text.length > maxInputChars) {
    return { text, changed: false, runs: 0, linesRemoved: 0 };
  }

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const endsWithEol = text.endsWith('\n');
  const lines = text.split(/\r?\n/);
  if (endsWithEol) lines.pop();

  const out = [];
  let runs = 0;
  let linesRemoved = 0;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    let next = index + 1;
    while (next < lines.length && lines[next] === line) next += 1;
    const runLength = next - index;
    if (runLength >= minRun && line.trim().length > 0) {
      out.push(line);
      out.push(`… (identical line repeated ${runLength} times; ${runLength - 1} duplicates omitted)`);
      runs += 1;
      linesRemoved += runLength - 1;
    } else {
      for (let cursor = index; cursor < next; cursor += 1) out.push(line);
    }
    index = next;
  }

  if (runs === 0) return { text, changed: false, runs: 0, linesRemoved: 0 };
  return {
    text: out.join(eol) + (endsWithEol ? eol : ''),
    changed: true,
    runs,
    linesRemoved,
  };
}

/**
 * Fold repeated lines across the text blocks of a tool result's content array.
 * Non-text blocks are preserved untouched.
 *
 * @param {unknown} content
 * @param {{ minRun?: number, maxInputChars?: number }} [options]
 * @returns {{ content: unknown, changed: boolean, runs: number, linesRemoved: number }}
 */
export function foldContentBlocks(content, options = {}) {
  if (!Array.isArray(content) || content.length === 0) {
    return { content, changed: false, runs: 0, linesRemoved: 0 };
  }
  let changed = false;
  let runs = 0;
  let linesRemoved = 0;
  const next = content.map((block) => {
    if (!block || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') {
      return block;
    }
    const folded = foldRepeatedLines(block.text, options);
    if (!folded.changed) return block;
    changed = true;
    runs += folded.runs;
    linesRemoved += folded.linesRemoved;
    return { ...block, text: folded.text };
  });
  return changed
    ? { content: next, changed: true, runs, linesRemoved }
    : { content, changed: false, runs: 0, linesRemoved: 0 };
}
