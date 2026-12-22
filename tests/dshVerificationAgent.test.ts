import { pathToFileURL } from 'node:url';
import path from 'node:path';

import { beforeAll, describe, expect, test } from 'vitest';

let helpers: typeof import('../dsh-bundles/lobsterai-host/plugins/verification-agent-helpers.mjs');

beforeAll(async () => {
  helpers = await import(pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/verification-agent-helpers.mjs')).href);
});

describe('verification agent helpers: arguments and prompts', () => {
  test('normalizes task, files, and criteria with limits and de-duplication', () => {
    const result = helpers.normalizeVerificationArgs({
      task: '  Implement retry and cover it with tests  ',
      files: [' /repo/src/a.ts ', '/repo/src/a.ts', '', '/repo/src/b.ts', 42],
      criteria: ['unit tests pass', '  ', 'no unbounded retry loop'],
    });
    expect(result).toEqual({
      ok: true,
      value: {
        task: 'Implement retry and cover it with tests',
        files: ['/repo/src/a.ts', '/repo/src/b.ts'],
        criteria: ['unit tests pass', 'no unbounded retry loop'],
      },
    });

    expect(helpers.normalizeVerificationArgs({ task: '   ' })).toEqual({
      ok: false,
      error: expect.stringContaining('non-empty `task`'),
    });
    expect(helpers.normalizeVerificationArgs(null).ok).toBe(false);
    expect(helpers.normalizeVerificationArgs({ task: 'x'.repeat(helpers.VERIFICATION_LIMITS.taskChars + 1) }).ok).toBe(false);
    expect(helpers.normalizeVerificationArgs({ task: 'ok', files: 'not-an-array' }).ok).toBe(false);
    expect(helpers.normalizeVerificationArgs({ task: 'ok', criteria: [123] }).ok).toBe(true);
  });

  test('caps file and criteria counts and truncates long criteria', () => {
    const manyFiles = Array.from({ length: 60 }, (_, index) => `/repo/file-${index}.ts`);
    const manyCriteria = Array.from({ length: 30 }, () => 'c'.repeat(1200));
    const result = helpers.normalizeVerificationArgs({ task: 'check', files: manyFiles, criteria: manyCriteria });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.files).toHaveLength(helpers.VERIFICATION_LIMITS.files);
    expect(result.value.criteria).toHaveLength(helpers.VERIFICATION_LIMITS.criteria);
    expect(result.value.criteria[0]).toHaveLength(helpers.VERIFICATION_LIMITS.criterionChars);
  });

  test('builds a self-contained read-only prompt and a synthetic verifier context', () => {
    const args = helpers.normalizeVerificationArgs({
      task: 'Add a retry helper to src/retry.ts',
      files: ['/workspace/src/retry.ts'],
      criteria: ['retry stops after the configured limit'],
    });
    expect(args.ok).toBe(true);
    if (!args.ok) return;

    const prompt = helpers.buildVerificationPrompt(args.value, { cwd: '/workspace' });
    expect(prompt).toContain('Add a retry helper to src/retry.ts');
    expect(prompt).toContain('Working directory: /workspace');
    expect(prompt).toContain('- /workspace/src/retry.ts');
    expect(prompt).toContain('- retry stops after the configured limit');
    expect(prompt).toContain('VERDICT: PASS or VERDICT: NEEDS_FIX');

    const minimal = helpers.buildVerificationPrompt({ task: 'Check docs', files: [], criteria: [] }, { cwd: '/w' });
    expect(minimal).toContain('- (none provided)');
    expect(minimal).toContain('- (none provided; check against the task)');

    expect(helpers.buildVerificationChildContext({ cwd: '/workspace' })).toEqual({
      agentId: 'verification',
      workspaceDir: '/workspace',
      permissionPreset: 'read-only',
      memoryEnabled: false,
      allowedSkillIds: [],
      customSystemPrompt: helpers.VERIFICATION_SYSTEM_PROMPT,
    });
    expect(helpers.VERIFICATION_SYSTEM_PROMPT).toContain('read-only');
    expect(helpers.VERIFICATION_SYSTEM_PROMPT).toContain('VERDICT: PASS | NEEDS_FIX');
  });
});

describe('verification agent helpers: read-only policy and verdict parsing', () => {
  test('allows only read-only inspection tools', () => {
    for (const allowed of ['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch']) {
      expect(helpers.isVerificationToolAllowed(allowed)).toBe(true);
    }
    for (const denied of ['write', 'edit', 'apply_patch', 'bash', 'pwsh', 'subagent', 'lobster_verify', 'lobster_deliver_file', 'lobster_memory_save', 'todo_write', '']) {
      expect(helpers.isVerificationToolAllowed(denied)).toBe(false);
    }
    expect(helpers.isVerificationToolAllowed(undefined)).toBe(false);
  });

  test('parses PASS / NEEDS_FIX / FAIL markers and falls back to unknown', () => {
    const report = 'VERDICT: PASS\nSUMMARY: Looks good.\nEVIDENCE:\n- a.ts:12\nISSUES:\n- (none)';
    expect(helpers.parseVerificationReport([{ type: 'text', text: report }])).toEqual({
      verdict: 'pass',
      report,
      hasMarker: true,
    });

    expect(helpers.parseVerificationReport([{ type: 'text', text: 'intro\n**VERDICT:** NEEDS_FIX\nISSUES:\n- missing test' }]).verdict)
      .toBe('needs_fix');
    expect(helpers.parseVerificationReport([{ type: 'text', text: '### VERDICT: FAIL\nISSUES:\n- broken' }]).verdict)
      .toBe('needs_fix');
    expect(helpers.parseVerificationReport([{ type: 'text', text: '- VERDICT：PASS\nok' }]).verdict).toBe('pass');
    expect(helpers.parseVerificationReport([{ type: 'text', text: 'VERDICT: PASSWEAK' }])).toMatchObject({ verdict: 'unknown', hasMarker: false });
    expect(helpers.parseVerificationReport([{ type: 'image' }, { type: 'text', text: 'Looks fine to me' }]))
      .toEqual({ verdict: 'unknown', report: 'Looks fine to me', hasMarker: false });
    expect(helpers.parseVerificationReport([])).toEqual({ verdict: 'unknown', report: '', hasMarker: false });
    expect(helpers.parseVerificationReport('not blocks')).toEqual({ verdict: 'unknown', report: '', hasMarker: false });
  });

  test('joins multiple text blocks and caps oversized reports', () => {
    const parsed = helpers.parseVerificationReport([
      { type: 'text', text: 'VERDICT: PASS' },
      { type: 'text', text: 'SUMMARY: ' + 'x'.repeat(helpers.VERIFICATION_LIMITS.reportChars + 100) },
    ]);
    expect(parsed.verdict).toBe('pass');
    expect(parsed.report.length).toBeLessThanOrEqual(helpers.VERIFICATION_LIMITS.reportChars);
  });

  test('formats tool results so unknown verdicts can never read as verified', () => {
    expect(helpers.formatVerificationText({ verdict: 'pass', report: 'ok' }))
      .toBe('Verification: PASS\n\nok');
    expect(helpers.formatVerificationText({ verdict: 'needs_fix', report: 'missing tests' }))
      .toContain('NEEDS_FIX');
    const unknown = helpers.formatVerificationText({ verdict: 'unknown', report: '' });
    expect(unknown).toContain('UNKNOWN (not verified)');
    expect(unknown).toContain('(the verifier returned no report)');
  });
});
