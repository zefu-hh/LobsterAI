import { describe, expect, test, vi } from 'vitest';

import { DecisionModelProvider } from '../../../shared/decisionModel/constants';
import { DSH_SKILL_INSTALL_TOOL, DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import type { DecisionFetch } from '../decisionModelClient';
import { type DecisionModelConfig, DEFAULT_DECISION_MODEL_CONFIG } from '../decisionModelConfig';
import {
  APPROVAL_CLASSIFIER_MAX_COMMAND_CHARS,
  APPROVAL_CLASSIFIER_QUESTION_ID,
  buildApprovalClassifierInput,
  classifyDshToolApproval,
  interpretApprovalClassifierAnswer,
  isApprovalClassifierEligible,
} from './approvalClassifier';
import { evaluateDshToolApprovalWithClassifier } from './dshHostBridgeWiring';
import {
  DshApprovalAskScope,
  type DshBridgeApprovalDecision,
  type DshBridgeApprovalEvaluateRequest,
} from './dshHostManager';

const activeConfig = (overrides: Partial<DecisionModelConfig> = {}): DecisionModelConfig => ({
  ...DEFAULT_DECISION_MODEL_CONFIG,
  enabled: true,
  approvalAutoAllow: true,
  provider: DecisionModelProvider.TypeSafe,
  model: 'jev-latest',
  apiKey: 'test-key',
  apiKeys: { [DecisionModelProvider.TypeSafe]: 'test-key' },
  ...overrides,
});

const request = (overrides: Partial<DshBridgeApprovalEvaluateRequest> = {}): DshBridgeApprovalEvaluateRequest => ({
  toolName: 'bash',
  args: { command: 'rm -rf build' },
  agentId: 'main',
  sessionId: 'session-1',
  callId: 'call-1',
  permissionPreset: DshPermissionPreset.WorkspaceWrite,
  effectiveWorkdir: '/workspace/project',
  ...overrides,
});

const askDecision = (
  scope: DshApprovalAskScope | undefined = DshApprovalAskScope.ShellDestructive,
): DshBridgeApprovalDecision => ({
  kind: 'ask',
  reason: 'Destructive command requires confirmation (recursive-delete): rm -rf build',
  ...(scope ? { askScope: scope } : {}),
});

function choiceFetch(choice: string, confidence: number | null): DecisionFetch {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      model: 'jev-latest',
      answers: {
        [APPROVAL_CLASSIFIER_QUESTION_ID]: choice === 'invalid'
          ? { type: 'choice', choice: 'not-an-option', confidence: 0.99 }
          : {
            type: 'choice',
            choice,
            ...(confidence === null ? {} : { confidence }),
            probabilities: { allow: 0.5, ask: 0.5 },
          },
      },
    }),
  }));
}

describe('approval classifier eligibility', () => {
  test('accepts only opt-in shell safety asks in workspace-write sessions', () => {
    expect(isApprovalClassifierEligible(request(), askDecision(), activeConfig())).toBe(true);
    expect(isApprovalClassifierEligible(
      request({ permissionPreset: undefined }),
      askDecision(DshApprovalAskScope.ShellCaution),
      activeConfig(),
    )).toBe(true);

    expect(isApprovalClassifierEligible(request(), askDecision(), activeConfig({ approvalAutoAllow: false }))).toBe(false);
    expect(isApprovalClassifierEligible(request(), askDecision(), activeConfig({ enabled: false }))).toBe(false);
    expect(isApprovalClassifierEligible(
      request(),
      askDecision(DshApprovalAskScope.ShellDestructive),
      activeConfig({ apiKey: '', apiKeys: {} }),
    )).toBe(false);
    expect(isApprovalClassifierEligible(request(), { kind: 'allow' }, activeConfig())).toBe(false);
    expect(isApprovalClassifierEligible(request(), { kind: 'ask', reason: 'untagged ask' }, activeConfig())).toBe(false);
    expect(isApprovalClassifierEligible(request({ remoteRequestId: 'remote-1' }), askDecision(), activeConfig())).toBe(false);
    expect(isApprovalClassifierEligible(
      request({ permissionPreset: DshPermissionPreset.ReadOnly }),
      askDecision(),
      activeConfig(),
    )).toBe(false);
    expect(isApprovalClassifierEligible(
      request({ permissionPreset: DshPermissionPreset.FullAccess }),
      askDecision(),
      activeConfig(),
    )).toBe(false);
    expect(isApprovalClassifierEligible(request({ args: {} }), askDecision(), activeConfig())).toBe(false);
    expect(isApprovalClassifierEligible(
      request({ args: { command: `rm -rf ${'x'.repeat(APPROVAL_CLASSIFIER_MAX_COMMAND_CHARS)}` } }),
      askDecision(),
      activeConfig(),
    )).toBe(false);
  });

  test('builds a command-scoped choice question and refuses oversized commands', () => {
    const input = buildApprovalClassifierInput(
      request({ toolName: 'pwsh', args: { command: 'npm run lint' } }),
      askDecision(DshApprovalAskScope.ShellCaution) as Extract<DshBridgeApprovalDecision, { kind: 'ask' }>,
    );
    expect(input).not.toBeNull();
    expect(input?.state).toMatchObject({
      tool: 'pwsh',
      command: 'npm run lint',
      working_directory: '/workspace/project',
      permission_preset: DshPermissionPreset.WorkspaceWrite,
      heuristic_finding: expect.stringContaining('requires confirmation'),
    });
    expect(input?.questions).toHaveLength(1);
    expect(input?.questions[0]).toMatchObject({
      id: APPROVAL_CLASSIFIER_QUESTION_ID,
      type: 'choice',
      options: [{ name: 'allow' }, { name: 'ask' }],
    });
    expect(buildApprovalClassifierInput(
      request({ args: { command: '' } }),
      askDecision() as Extract<DshBridgeApprovalDecision, { kind: 'ask' }>,
    )).toBeNull();
  });

  test('trusts only a confident allow choice', () => {
    expect(interpretApprovalClassifierAnswer({ type: 'choice', choice: 'allow', confidence: 0.92, probabilities: null })).toBe('allow');
    expect(interpretApprovalClassifierAnswer({ type: 'choice', choice: 'allow', confidence: 0.84, probabilities: null })).toBe('ask');
    expect(interpretApprovalClassifierAnswer({ type: 'choice', choice: 'allow', confidence: null, probabilities: null })).toBe('ask');
    expect(interpretApprovalClassifierAnswer({ type: 'choice', choice: 'ask', confidence: 0.99, probabilities: null })).toBe('ask');
    expect(interpretApprovalClassifierAnswer({ type: 'invalid', reason: 'bad' })).toBe('ask');
    expect(interpretApprovalClassifierAnswer({ type: 'boolean', probability: 0.99 })).toBe('ask');
    expect(interpretApprovalClassifierAnswer(undefined)).toBe('ask');
  });
});

describe('classifyDshToolApproval', () => {
  test('auto-approves a high-confidence allow from the decision model', async () => {
    const fetch = choiceFetch('allow', 0.95);
    const result = await classifyDshToolApproval(request(), askDecision(), {
      getConfig: () => activeConfig(),
      fetch,
    });
    expect(result).toEqual({ kind: 'allow' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { body: string }];
    expect(init.body).toContain('rm -rf build');
    expect(init.body).toContain('/workspace/project');
  });

  test('keeps the confirmation for low confidence, ask verdicts, invalid answers, and errors', async () => {
    for (const fetch of [choiceFetch('allow', 0.5), choiceFetch('ask', 0.99), choiceFetch('invalid', 0.99)]) {
      const decision = askDecision();
      expect(await classifyDshToolApproval(request(), decision, { getConfig: () => activeConfig(), fetch })).toBe(decision);
    }

    const failingFetch = vi.fn(async () => { throw new Error('network down'); }) as unknown as DecisionFetch;
    const decision = askDecision();
    expect(await classifyDshToolApproval(request(), decision, { getConfig: () => activeConfig(), fetch: failingFetch })).toBe(decision);

    const unreachable = vi.fn(async () => ({ ok: false, status: 503, text: async () => 'unavailable' })) as unknown as DecisionFetch;
    expect(await classifyDshToolApproval(request(), decision, { getConfig: () => activeConfig(), fetch: unreachable })).toBe(decision);
  });

  test('never calls the model unless enabled and opted in', async () => {
    const fetch = choiceFetch('allow', 0.99);
    const decision = askDecision();
    expect(await classifyDshToolApproval(request(), decision, {
      getConfig: () => activeConfig({ approvalAutoAllow: false }),
      fetch,
    })).toBe(decision);
    expect(await classifyDshToolApproval(request(), decision, {
      getConfig: () => activeConfig({ enabled: false }),
      fetch,
    })).toBe(decision);
    expect(await classifyDshToolApproval(request({ remoteRequestId: 'remote' }), decision, {
      getConfig: () => activeConfig(),
      fetch,
    })).toBe(decision);
    expect(fetch).not.toHaveBeenCalled();

    const throwingConfig = vi.fn(() => { throw new Error('store closed'); });
    expect(await classifyDshToolApproval(request(), decision, { getConfig: throwingConfig, fetch })).toBe(decision);
  });
});

describe('evaluateDshToolApprovalWithClassifier', () => {
  test('tags heuristic shell asks and lets a classifier only upgrade tagged asks', async () => {
    const destructiveRequest = request({ args: { command: 'rm -rf /tmp/old' } });
    const base = await evaluateDshToolApprovalWithClassifier(destructiveRequest);
    expect(base).toMatchObject({ kind: 'ask', askScope: DshApprovalAskScope.ShellDestructive });

    const classifier = vi.fn(async () => ({ kind: 'allow' as const }));
    const upgraded = await evaluateDshToolApprovalWithClassifier(destructiveRequest, undefined, classifier);
    expect(upgraded).toEqual({ kind: 'allow' });
    expect(classifier).toHaveBeenCalledWith(
      destructiveRequest,
      expect.objectContaining({ kind: 'ask', askScope: DshApprovalAskScope.ShellDestructive }),
    );

    const fallback = await evaluateDshToolApprovalWithClassifier(destructiveRequest, undefined, async () => null);
    expect(fallback).toEqual(base);

    const throwing = vi.fn(async () => { throw new Error('boom'); });
    expect(await evaluateDshToolApprovalWithClassifier(destructiveRequest, undefined, throwing)).toEqual(base);
  });

  test('does not consult the classifier for allows, passthroughs, or untagged asks', async () => {
    const classifier = vi.fn(async () => ({ kind: 'allow' as const }));

    const safe = await evaluateDshToolApprovalWithClassifier(
      request({ args: { command: 'ls -la' } }),
      undefined,
      classifier,
    );
    expect(safe).toEqual({ kind: 'passthrough' });

    const pluginAsk = await evaluateDshToolApprovalWithClassifier(
      request({ toolName: DSH_SKILL_INSTALL_TOOL, args: { action: 'install' } }),
      undefined,
      classifier,
    );
    expect(pluginAsk.kind).toBe('ask');
    expect(pluginAsk).not.toHaveProperty('askScope');
    expect(classifier).not.toHaveBeenCalled();
  });
});
