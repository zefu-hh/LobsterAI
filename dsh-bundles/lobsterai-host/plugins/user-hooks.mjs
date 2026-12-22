/**
 * @lobsterai/dsh-bundle — User-defined tool lifecycle hooks plugin.
 *
 * Reads `<userData>/hooks.json` and `<session cwd>/.dsh/hooks.json`, then lets
 * matching commands observe or block tool calls on `tools/pre-execute`
 * (`PreToolUse`) and `tools/post-execute` (`PostToolUse`). All logic lives in
 * `user-hooks-runtime.mjs`; the pure helpers live in `user-hooks-helpers.mjs`.
 */

import { applyUserHooks } from './user-hooks-runtime.mjs';

export const name = 'lobster-user-hooks';
export const inject = ['tools'];

export function apply(ctx) {
  applyUserHooks(ctx);
}
