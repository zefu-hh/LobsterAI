/**
 * @lobsterai/dsh-bundle — Fold repeated identical lines in shell tool output.
 *
 * `tools/post-execute` wrapper: after approval and any downstream decision, for
 * shell / job-output tools only, consecutive identical non-blank lines are
 * folded to the first line plus a "repeated N times" annotation. This keeps a
 * loop of identical errors (e.g. Get-Content -Raw with -TotalCount inside
 * ForEach-Object) from flooding the UI and the model context.
 *
 * Fail-soft: any error or unexpected shape leaves the decision unchanged.
 */

import { foldContentBlocks, shouldFoldToolOutput } from './tool-output-dedupe-helpers.mjs';

export const name = 'lobster-tool-output-dedupe';
export const inject = ['tools'];

export function apply(ctx) {
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    try {
      if (!decision || decision.kind !== 'accept') return decision;
      if (!exec || !shouldFoldToolOutput(exec.name)) return decision;
      // A downstream decision that replaces the canonical value regenerates
      // content from that value; do not override it with a folded copy.
      if (Object.hasOwn(decision, 'value')) return decision;
      const source = Object.hasOwn(decision, 'content') ? decision.content : result?.content;
      const folded = foldContentBlocks(source);
      if (!folded.changed) return decision;
      return { ...decision, content: folded.content };
    } catch {
      return decision;
    }
  });
}
