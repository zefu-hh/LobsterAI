import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const pluginUrl = (name: string) =>
  pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins', `${name}.mjs`)).href;

const quote = (value: string) => `"${value}"`;

let helpers: typeof import('../dsh-bundles/lobsterai-host/plugins/user-hooks-helpers.mjs');
let runtime: typeof import('../dsh-bundles/lobsterai-host/plugins/user-hooks-runtime.mjs');

let tempRoot: string;
let workspacesDir: string;
let projectDir: string;
let scriptsDir: string;

function commandFor(scriptName: string): string {
  return `${quote(process.execPath)} ${quote(path.join(scriptsDir, scriptName))}`;
}

function writeProjectHooks(hooks: unknown): string {
  const dir = path.join(projectDir, '.dsh');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'hooks.json');
  writeFileSync(file, JSON.stringify(hooks), 'utf8');
  return file;
}

function setupCtx() {
  const preHandlers: Array<(exec: any, next: () => Promise<any>) => Promise<any>> = [];
  const postHandlers: Array<(exec: any, result: any, next: () => Promise<any>) => Promise<any>> = [];
  const logger = { warn: vi.fn() };
  const ctx = {
    logger,
    on(name: string, handler: any) {
      if (name === 'tools/pre-execute') preHandlers.push(handler);
      if (name === 'tools/post-execute') postHandlers.push(handler);
    },
    get: () => undefined,
    effect: () => {},
  };
  return { ctx, logger, preHandlers, postHandlers };
}

function makeExec(overrides: Record<string, unknown> = {}) {
  return {
    name: 'edit',
    arguments: { file_path: path.join(projectDir, 'src', 'app.ts') },
    callId: 'call-1',
    signal: new AbortController().signal,
    agent: { session: { id: 'session-1', header: { cwd: projectDir } } },
    ...overrides,
  };
}

beforeAll(async () => {
  helpers = await import(pluginUrl('user-hooks-helpers'));
  runtime = await import(pluginUrl('user-hooks-runtime'));

  tempRoot = mkdtempSync(path.join(tmpdir(), 'lobster-user-hooks-'));
  workspacesDir = path.join(tempRoot, 'workspaces');
  projectDir = path.join(tempRoot, 'project');
  scriptsDir = path.join(tempRoot, 'hook-scripts');
  mkdirSync(workspacesDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(scriptsDir, { recursive: true });

  writeFileSync(path.join(scriptsDir, 'guard-env.js'), `
    let raw = '';
    process.stdin.on('data', (chunk) => { raw += chunk; });
    process.stdin.on('end', () => {
      const payload = JSON.parse(raw || '{}');
      if (payload.tool_name === 'edit' && String(payload.tool_input?.file_path || '').endsWith('.env')) {
        process.stderr.write('Editing .env is blocked by project policy.');
        process.exit(2);
      }
      process.exit(0);
    });
  `);
  writeFileSync(path.join(scriptsDir, 'post-context.js'), `
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: 'Remember to run npm test after edits.',
      },
    }));
  `);
  writeFileSync(path.join(scriptsDir, 'post-block.js'), `
    process.stderr.write('Lint failed: run npm run lint before finishing.');
    process.exit(2);
  `);
  writeFileSync(path.join(scriptsDir, 'post-context-and-block.js'), `
    process.stdout.write(JSON.stringify({ additionalContext: 'collected context' }));
    process.stderr.write('Blocked after collecting context.');
    process.exit(2);
  `);
  writeFileSync(path.join(scriptsDir, 'fail.js'), 'process.exit(3);');
  writeFileSync(path.join(scriptsDir, 'payload-echo.js'), `
    let raw = '';
    process.stdin.on('data', (chunk) => { raw += chunk; });
    process.stdin.on('end', () => {
      const payload = JSON.parse(raw || '{}');
      process.stdout.write(JSON.stringify({
        decision: 'block',
        reason: [payload.hook_event_name, payload.tool_name, payload.tool_use_id, payload.tool_input?.command, payload.agent_id].join('|'),
      }));
    });
  `);
  writeFileSync(path.join(scriptsDir, 'slow.js'), 'setTimeout(() => process.exit(0), 30000);');
  writeFileSync(path.join(scriptsDir, 'big-output.js'), `
    process.stdout.write('x'.repeat(5000));
    process.exit(0);
  `);
});

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('user-hooks helpers: config normalization and matching', () => {
  test('normalizes matcher groups and command hooks with defaults and limits', () => {
    const { config, warnings } = helpers.normalizeUserHooksConfig({
      version: 1,
      hooks: {
        PreToolUse: [
          { matcher: 'bash|pwsh', hooks: [{ type: 'command', command: '  guard  ' }] },
          { hooks: [{ command: 'all-tools', timeout: 999 }] },
          { matcher: '[', hooks: [{ command: 'invalid-regex' }] },
          { matcher: 'edit', hooks: [{ type: 'http', command: 'nope' }, { command: '' }, { command: 'ok', timeout: 0 }] },
        ],
        UnknownEvent: [{ hooks: [{ command: 'ignored' }] }],
      },
    });
    expect(warnings.some(warning => warning.includes('UnknownEvent'))).toBe(true);
    expect(warnings.some(warning => warning.includes('invalid matcher'))).toBe(true);
    expect(warnings.some(warning => warning.includes('unsupported hook type'))).toBe(true);
    expect(config.PreToolUse).toHaveLength(3);
    expect(config.PostToolUse).toEqual([]);
    const [grouped, all, edit] = config.PreToolUse as any[];
    expect(grouped.commands).toEqual([{ command: 'guard', timeoutSeconds: 30 }]);
    expect(all.matchesAll).toBe(true);
    expect(all.commands).toEqual([{ command: 'all-tools', timeoutSeconds: 120 }]);
    expect(edit.commands).toEqual([{ command: 'ok', timeoutSeconds: 30 }]);
  });

  test('rejects non-object documents and wrong shapes without throwing', () => {
    for (const raw of [null, [], 'text', 42]) {
      const result = helpers.normalizeUserHooksConfig(raw);
      expect(result.config.PreToolUse).toEqual([]);
      expect(result.warnings.length).toBeGreaterThan(0);
    }
    const badHooks = helpers.normalizeUserHooksConfig({ hooks: { PreToolUse: 'nope' } });
    expect(badHooks.warnings.some(warning => warning.includes('must be an array'))).toBe(true);
    const missingHooks = helpers.normalizeUserHooksConfig({ hooks: { PostToolUse: [{ matcher: '*' }] } });
    expect(missingHooks.warnings.some(warning => warning.includes('no hooks array'))).toBe(true);
  });

  test('caps matcher groups and hooks per matcher', () => {
    const manyGroups = {
      hooks: {
        PreToolUse: Array.from({ length: 40 }, (_, i) => ({ matcher: `t${i}`, hooks: [{ command: `c${i}` }] })),
      },
    };
    const groups = helpers.normalizeUserHooksConfig(manyGroups);
    expect(groups.config.PreToolUse).toHaveLength(helpers.USER_HOOK_LIMITS.matcherGroupsPerEvent);
    expect(groups.warnings.some(warning => warning.includes('only the first'))).toBe(true);

    const manyHooks = {
      hooks: {
        PostToolUse: [{ matcher: '*', hooks: Array.from({ length: 12 }, (_, i) => ({ command: `h${i}` })) }],
      },
    };
    const hooks = helpers.normalizeUserHooksConfig(manyHooks);
    expect(hooks.config.PostToolUse[0].commands).toHaveLength(helpers.USER_HOOK_LIMITS.hooksPerMatcher);
  });

  test('selects matching hooks for the event and tool only', () => {
    const { config } = helpers.normalizeUserHooksConfig({
      hooks: {
        PreToolUse: [
          { matcher: '^edit$', hooks: [{ command: 'edit-guard' }] },
          { matcher: '*', hooks: [{ command: 'always' }] },
        ],
        PostToolUse: [{ matcher: 'write', hooks: [{ command: 'after-write' }] }],
      },
    });
    expect(helpers.selectUserHooks(config, 'PreToolUse', 'edit').map(h => h.command)).toEqual(['edit-guard', 'always']);
    expect(helpers.selectUserHooks(config, 'PreToolUse', 'bash').map(h => h.command)).toEqual(['always']);
    expect(helpers.selectUserHooks(config, 'PostToolUse', 'write').map(h => h.command)).toEqual(['after-write']);
    expect(helpers.selectUserHooks(config, 'PostToolUse', 'edit')).toEqual([]);
    expect(helpers.selectUserHooks(null, 'PreToolUse', 'edit')).toEqual([]);
  });
});

describe('user-hooks helpers: payload and outcome interpretation', () => {
  test('builds payloads with optional fields and summarized tool responses', () => {
    const payload = helpers.buildHookPayload({
      event: 'PostToolUse',
      sessionId: 's1',
      agentId: 'main',
      cwd: '/project',
      toolName: 'read',
      toolInput: { path: 'a.txt' },
      callId: 'call-9',
      toolResponse: helpers.summarizeToolResponse({ content: [{ type: 'text', text: 'a'.repeat(20) }, { type: 'image' }, { type: 'text', text: 'tail' }], isError: false }, 25),
    });
    expect(payload).toMatchObject({
      hook_event_name: 'PostToolUse',
      session_id: 's1',
      agent_id: 'main',
      cwd: '/project',
      tool_name: 'read',
      tool_input: { path: 'a.txt' },
      tool_use_id: 'call-9',
      call_id: 'call-9',
      tool_response: { is_error: false, content: expect.stringContaining('[ima') },
    });
    const response = (payload.tool_response as any).content as string;
    expect(response).not.toContain('tail');
    expect(response.endsWith('…[truncated]')).toBe(true);
    expect(helpers.summarizeToolResponse({ content: [{ type: 'text', text: 'line1' }, { type: 'image' }, { type: 'text', text: 'line2' }], isError: true }, 200))
      .toEqual({ is_error: true, content: 'line1\n[image]\nline2' });
  });

  test('PreToolUse denies on exit code 2 and on both JSON decision shapes', () => {
    expect(helpers.interpretUserHookOutcome('PreToolUse', { exitCode: 2, stdout: '', stderr: 'nope' }))
      .toEqual({ action: 'deny', reason: 'nope' });
    expect(helpers.interpretUserHookOutcome('PreToolUse', { exitCode: 2, stdout: 'stdout reason', stderr: '' }))
      .toEqual({ action: 'deny', reason: 'stdout reason' });
    expect(helpers.interpretUserHookOutcome('PreToolUse', { exitCode: 0, stdout: '{"decision":"block","reason":"no touch"}', stderr: '' }))
      .toEqual({ action: 'deny', reason: 'no touch' });
    expect(helpers.interpretUserHookOutcome('PreToolUse', { exitCode: 0, stdout: '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"denied"}}', stderr: '' }))
      .toEqual({ action: 'deny', reason: 'denied' });
    expect(helpers.interpretUserHookOutcome('PreToolUse', { exitCode: 0, stdout: '{"hookSpecificOutput":{"permissionDecision":"allow"}}', stderr: '' }))
      .toEqual({ action: 'ignore' });
  });

  test('PostToolUse blocks, collects context, and fails open on non-decision outcomes', () => {
    expect(helpers.interpretUserHookOutcome('PostToolUse', { exitCode: 2, stdout: '', stderr: 'lint failed' }))
      .toEqual({ action: 'block', reason: 'lint failed' });
    expect(helpers.interpretUserHookOutcome('PostToolUse', { exitCode: 0, stdout: '{"decision":"block","reason":"fix first"}', stderr: '' }))
      .toEqual({ action: 'block', reason: 'fix first' });
    expect(helpers.interpretUserHookOutcome('PostToolUse', { exitCode: 0, stdout: '{"hookSpecificOutput":{"additionalContext":"check tests"}}', stderr: '' }))
      .toEqual({ action: 'context', context: 'check tests' });
    expect(helpers.interpretUserHookOutcome('PostToolUse', { exitCode: 0, stdout: '{"additionalContext":"top level"}', stderr: '' }))
      .toEqual({ action: 'context', context: 'top level' });
    expect(helpers.interpretUserHookOutcome('PostToolUse', { exitCode: 0, stdout: 'plain debug output', stderr: '' }))
      .toEqual({ action: 'ignore' });
    expect(helpers.interpretUserHookOutcome('PostToolUse', { exitCode: 3, stdout: '', stderr: 'crash' }))
      .toEqual({ action: 'ignore', warning: 'hook exited with code 3' });
    expect(helpers.interpretUserHookOutcome('PostToolUse', { exitCode: null, stdout: '', stderr: '', timedOut: true }))
      .toEqual({ action: 'ignore', warning: 'hook timed out and was ignored' });
    expect(helpers.interpretUserHookOutcome('PostToolUse', { exitCode: null, stdout: '', stderr: '', spawnError: 'ENOENT' }))
      .toEqual({ action: 'ignore', warning: 'hook could not start: ENOENT' });
    expect(helpers.interpretUserHookOutcome('PostToolUse', { exitCode: null, stdout: '', stderr: '', aborted: true }))
      .toEqual({ action: 'ignore' });
  });
});

describe('runCommandHook subprocess behavior', () => {
  test('delivers the JSON payload on stdin and returns the parsed decision output', async () => {
    const outcome = await helpers.runCommandHook({
      command: commandFor('payload-echo.js'),
      payload: {
        hook_event_name: 'PreToolUse',
        tool_name: 'bash',
        tool_use_id: 'call-7',
        agent_id: 'main',
        tool_input: { command: 'rm -rf build' },
      },
      cwd: projectDir,
      timeoutSeconds: 10,
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.timedOut).toBe(false);
    expect(outcome.spawnError).toBeNull();
    const interpreted = helpers.interpretUserHookOutcome('PreToolUse', outcome);
    expect(interpreted).toEqual({
      action: 'deny',
      reason: 'PreToolUse|bash|call-7|rm -rf build|main',
    });
  });

  test('captures stderr and exit code 2 from a blocking hook', async () => {
    const outcome = await helpers.runCommandHook({
      command: commandFor('post-block.js'),
      payload: {},
      cwd: projectDir,
      timeoutSeconds: 10,
    });
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toContain('Lint failed');
    expect(helpers.interpretUserHookOutcome('PostToolUse', outcome)).toEqual({
      action: 'block',
      reason: 'Lint failed: run npm run lint before finishing.',
    });
  });

  test('truncates oversized stdout to the configured cap', async () => {
    const outcome = await helpers.runCommandHook({
      command: commandFor('big-output.js'),
      payload: {},
      cwd: projectDir,
      timeoutSeconds: 10,
      maxOutputChars: 1000,
    });
    expect(outcome.stdout).toHaveLength(1000);
  });

  test('times out and terminates a slow hook', async () => {
    const startedAt = Date.now();
    const outcome = await helpers.runCommandHook({
      command: commandFor('slow.js'),
      payload: {},
      cwd: tmpdir(),
      timeoutSeconds: 1,
    });
    expect(outcome.timedOut).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(8000);
    expect(helpers.interpretUserHookOutcome('PostToolUse', outcome)).toEqual({
      action: 'ignore',
      warning: 'hook timed out and was ignored',
    });
  });

  test('settles as aborted when the cancellation signal fires', async () => {
    const controller = new AbortController();
    const pending = helpers.runCommandHook({
      command: commandFor('slow.js'),
      payload: {},
      cwd: tmpdir(),
      timeoutSeconds: 30,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 100);
    const outcome = await pending;
    expect(outcome.aborted).toBe(true);
    expect(helpers.interpretUserHookOutcome('PreToolUse', outcome)).toEqual({ action: 'ignore' });
  });
});

describe('user hooks runtime on DSH tool pipeline events', () => {
  const originalWorkspacesDir = process.env.LOBSTERAI_WORKSPACES_DIR;

  beforeAll(() => {
    process.env.LOBSTERAI_WORKSPACES_DIR = workspacesDir;
  });

  afterAll(() => {
    if (originalWorkspacesDir === undefined) delete process.env.LOBSTERAI_WORKSPACES_DIR;
    else process.env.LOBSTERAI_WORKSPACES_DIR = originalWorkspacesDir;
  });

  test('PreToolUse denies a matching call before approval and lets other calls through', async () => {
    writeProjectHooks({
      version: 1,
      hooks: {
        PreToolUse: [{ matcher: 'edit', hooks: [{ type: 'command', command: commandFor('guard-env.js'), timeout: 10 }] }],
      },
    });
    const { ctx, preHandlers } = setupCtx();
    runtime.applyUserHooks(ctx);
    expect(preHandlers).toHaveLength(1);

    const blockedNext = vi.fn(async () => ({ kind: 'allow' }));
    const blocked = await preHandlers[0](makeExec({ arguments: { file_path: path.join(projectDir, '.env') } }), blockedNext);
    expect(blocked).toEqual({ kind: 'deny', reason: 'Editing .env is blocked by project policy.' });
    expect(blockedNext).not.toHaveBeenCalled();

    const allowedNext = vi.fn(async () => ({ kind: 'ask', reason: 'approval' }));
    const allowed = await preHandlers[0](makeExec(), allowedNext);
    expect(allowed).toEqual({ kind: 'ask', reason: 'approval' });
    expect(allowedNext).toHaveBeenCalledTimes(1);
  });

  test('PreToolUse skips unmatched tools, remote hosts, and absent configs', async () => {
    writeProjectHooks({
      version: 1,
      hooks: { PreToolUse: [{ matcher: 'bash', hooks: [{ command: commandFor('guard-env.js') }] }] },
    });
    const { ctx, preHandlers } = setupCtx();
    runtime.applyUserHooks(ctx);
    const next = vi.fn(async () => ({ kind: 'allow' }));

    expect(await preHandlers[0](makeExec(), next)).toEqual({ kind: 'allow' });
    expect(await preHandlers[0](makeExec({ name: 'bash', host: { id: 'remote' } }), next)).toEqual({ kind: 'allow' });
    expect(next).toHaveBeenCalledTimes(2);

    rmSync(path.join(projectDir, '.dsh', 'hooks.json'));
    const { ctx: ctx2, preHandlers: handlers2 } = setupCtx();
    runtime.applyUserHooks(ctx2);
    const next2 = vi.fn(async () => ({ kind: 'allow' }));
    expect(await handlers2[0](makeExec({ name: 'bash' }), next2)).toEqual({ kind: 'allow' });
    expect(next2).toHaveBeenCalledTimes(1);
  });

  test('PostToolUse appends hook context as a user notice and preserves the downstream decision', async () => {
    writeProjectHooks({
      version: 1,
      hooks: { PostToolUse: [{ matcher: 'edit', hooks: [{ command: commandFor('post-context.js'), timeout: 10 }] }] },
    });
    const { ctx, postHandlers } = setupCtx();
    const createUserMessage = vi.fn(async (input: Record<string, unknown>) => ({ id: 'msg-1', role: 'user', ...input }));
    runtime.applyUserHooks(ctx, { createUserMessage });
    const exec = makeExec();
    const downstream = { kind: 'block', feedback: [{ type: 'text', text: 'edit rejected' }], additionalContexts: [{ id: 'existing' }] };
    const next = vi.fn(async () => downstream);
    const decision = await postHandlers[0](exec, { isError: true, content: [{ type: 'text', text: 'edit rejected' }] }, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(decision.kind).toBe('block');
    expect(decision.feedback).toEqual(downstream.feedback);
    expect(decision.additionalContexts).toHaveLength(2);
    expect(decision.additionalContexts[1]).toBe(downstream.additionalContexts[0]);
    expect(decision.additionalContexts[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: 'Remember to run npm test after edits.' }],
      source: { kind: 'lobster-user-hook', form: 'notice', summary: 'User hook context after edit' },
    });
  });

  test('PostToolUse blocks with hook feedback and keeps fail-open behavior', async () => {
    writeProjectHooks({
      version: 1,
      hooks: {
        PostToolUse: [
          { matcher: 'edit', hooks: [{ command: commandFor('post-block.js'), timeout: 10 }] },
          { matcher: 'write', hooks: [{ command: commandFor('fail.js'), timeout: 10 }] },
        ],
      },
    });
    const { ctx, postHandlers, logger } = setupCtx();
    const createUserMessage = vi.fn(async (input: Record<string, unknown>) => ({ id: 'msg-1', role: 'user', ...input }));
    runtime.applyUserHooks(ctx, { createUserMessage });
    const decision = await postHandlers[0](makeExec(), { isError: false, content: [{ type: 'text', text: 'saved' }, { type: 'image' }] }, async () => ({ kind: 'accept' }));
    expect(decision).toEqual({
      kind: 'block',
      feedback: [{ type: 'text', text: 'Lint failed: run npm run lint before finishing.' }],
    });

    const accepted = await postHandlers[0](makeExec({ name: 'write' }), { isError: false, content: 'ok' }, async () => ({ kind: 'accept', content: 'ok' }));
    expect(accepted).toEqual({ kind: 'accept', content: 'ok' });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('hook exited with code 3'));
  });

  test('PostToolUse tolerates invalid config JSON and still calls downstream', async () => {
    writeProjectHooks({});
    writeFileSync(path.join(projectDir, '.dsh', 'hooks.json'), '{ not json', 'utf8');
    const { ctx, postHandlers, logger } = setupCtx();
    runtime.applyUserHooks(ctx, { createUserMessage: vi.fn() });
    const next = vi.fn(async () => ({ kind: 'accept' }));
    const decision = await postHandlers[0](makeExec(), { isError: false, content: [] }, next);
    expect(decision).toEqual({ kind: 'accept' });
    expect(next).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('invalid JSON'));
  });

  test('reads the global config from the userData location and project config from session cwd', async () => {
    const globalFile = path.join(tempRoot, 'hooks.json');
    rmSync(path.join(projectDir, '.dsh', 'hooks.json'));
    writeFileSync(globalFile, JSON.stringify({
      hooks: { PreToolUse: [{ matcher: 'bash', hooks: [{ command: commandFor('payload-echo.js'), timeout: 10 }] }] },
    }), 'utf8');
    try {
      const { ctx, preHandlers } = setupCtx();
      runtime.applyUserHooks(ctx);
      const result = await preHandlers[0](makeExec({ name: 'bash', arguments: { command: 'git status' } }), async () => ({ kind: 'allow' }));
      expect(result).toEqual({ kind: 'deny', reason: 'PreToolUse|bash|call-1|git status|main' });
    } finally {
      rmSync(globalFile, { force: true });
    }
  });
});
