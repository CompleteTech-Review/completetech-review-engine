import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildSharedPrContext } from '../src/shared-pr-context.js';
import { executeWorkflowModelStep, type SyntheticTurnRequest } from '../src/workflow-model-step.js';
import { buildWorkflowTurnContext } from '../src/workflow-turn-context.js';

const BASE_DOMAIN = 'ctr-shared-pr-context-v1\n';
const TURN_DOMAIN = 'ctr-workflow-turn-context-v1\n';

const TENANT_ID = '00000000-0000-0000-0000-000000000010';
const RUN_ID_A = '00000000-0000-0000-0000-000000000101';
const RUN_ID_B = '00000000-0000-0000-0000-000000000202';
const SNAPSHOT_ID_A = '00000000-0000-0000-0000-000000001001';
const SNAPSHOT_ID_B = '00000000-0000-0000-0000-000000002002';
const REPOSITORY_ID = '00000000-0000-0000-0000-000000000020';
const INSTALLATION_ID = '00000000-0000-0000-0000-000000000030';
const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const MERGE_BASE_SHA = 'c'.repeat(40);

const MODEL_V1 = { provider: 'synthetic-provider', model: 'synthetic-model', modelRevision: 'v1' };
const MODEL_V2 = { provider: 'synthetic-provider', model: 'synthetic-model', modelRevision: 'v2' };

const TRANSCRIPT_MARKER = 'synthetic-transcript-marker-run-a-turn-1';
const FINDING_MARKER = 'synthetic-finding-marker-run-a-turn-2';
const DIFF_SENTINEL = 'ordinary-diff-content-no-turn-markers';

const digest = (content: string) => createHash('sha256').update(content).digest('hex');

function createBaseContext(runId: string, snapshotId: string) {
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 2,
    repositoryId: 3,
    owner: 'owner',
    repo: 'repo',
    pullNumber: 7,
    headSha: HEAD_SHA,
    baseSha: BASE_SHA,
    mergeBaseSha: MERGE_BASE_SHA,
    files: [],
    diff: DIFF_SENTINEL,
  });
  const section = (items: Array<Record<string, unknown>> = []) => ({
    formatVersion: 1,
    status: 'complete',
    tenantId: TENANT_ID,
    runId,
    snapshotId,
    headSha: HEAD_SHA,
    sourceId: 'synthetic-source',
    sourceDigest: 'd'.repeat(64),
    items,
  });
  return buildSharedPrContext({
    binding: {
      tenantId: TENANT_ID,
      runId,
      snapshotId,
      repositoryId: REPOSITORY_ID,
      pullNumber: 7,
      headSha: HEAD_SHA,
      app: 'review',
      installationId: INSTALLATION_ID,
      githubAppId: 1,
      githubInstallationId: 2,
      githubRepositoryId: 3,
      owner: 'owner',
      repo: 'repo',
    },
    capture: {
      document,
      contentHash: digest(document),
      tenantId: TENANT_ID,
      runId,
      snapshotId,
      repositoryId: REPOSITORY_ID,
      pullNumber: 7,
      headSha: HEAD_SHA,
      app: 'review',
      installationId: INSTALLATION_ID,
      githubAppId: 1,
    },
    auxiliary: {
      symbols: section(),
      requirements: section([{ id: 'req-1', text: 'requirement without turn markers' }]),
      evidence: section(),
    },
    budgetBytes: 100_000,
  });
}

function decodeTurnContext(encodedContext: string) {
  expect(encodedContext.startsWith(TURN_DOMAIN)).toBe(true);
  return JSON.parse(encodedContext.slice(TURN_DOMAIN.length)) as Record<string, unknown>;
}

function decodeBaseContext(encodedBase: string) {
  expect(encodedBase.startsWith(BASE_DOMAIN)).toBe(true);
  return JSON.parse(encodedBase.slice(BASE_DOMAIN.length)) as Record<string, unknown>;
}

function makeModelNode(
  id: string,
  dependsOn: string[],
  context: 'fresh' | 'continued',
  model = MODEL_V1,
) {
  return {
    id,
    type: 'model_turn' as const,
    dependsOn,
    config: {
      ...model,
      context,
      timeoutMs: 1000,
      maxOutputTokens: 200,
      maxCostMicrousd: 500,
    },
  };
}

function makeSyntheticResult(
  binding: { tenantId: string; runId: string; headSha: string },
  nodeId: string,
  model = MODEL_V1,
  output = 'synthetic-output',
) {
  return {
    binding,
    nodeId,
    model,
    output,
    outputTokens: 12,
    costMicrousd: 34,
  };
}

function makeFinding(headSha = HEAD_SHA, body = FINDING_MARKER) {
  return {
    id: 'finding-turn-2',
    fingerprint: 'fp-turn-2',
    agentId: 'synthetic-agent',
    title: 'synthetic finding title',
    body,
    severity: 'high' as const,
    evidenceLevel: 'model_inferred' as const,
    confidence: 0.75,
    file: 'src/example.ts',
    headSha,
  };
}

describe('turn context mode transition isolation', () => {
  it('isolates markers across fresh -> continued -> findings-only -> fresh sibling in one run', async () => {
    const binding = { tenantId: TENANT_ID, runId: RUN_ID_A, headSha: HEAD_SHA };
    const base = createBaseContext(RUN_ID_A, SNAPSHOT_ID_A);
    const baseSnapshot = structuredClone(base);
    const deadline = Date.now() + 5000;
    const capturedRequests: SyntheticTurnRequest[] = [];
    const executor = vi.fn(async (request: SyntheticTurnRequest) => {
      capturedRequests.push(request);
      return makeSyntheticResult(binding, request.nodeId, request.model, TRANSCRIPT_MARKER);
    });

    // 1. Fresh model turn from the shared PR context base.
    const turn1 = makeModelNode('turn-1-fresh', [], 'fresh', MODEL_V1);
    const turn1Outcome = await executeWorkflowModelStep(
      { node: turn1, binding, base, budgetBytes: 100_000, deadline },
      executor,
    );
    expect(turn1Outcome.status).toBe('completed');
    const turn1Encoded = capturedRequests[0]!.context.encodedContext;
    const turn1Payload = decodeTurnContext(turn1Encoded);
    expect(Object.keys(turn1Payload).sort()).toEqual(['base', 'formatVersion', 'mode']);
    expect(turn1Payload.mode).toBe('fresh');
    expect(turn1Payload.base).toBe(base.encodedContext);
    expect(turn1Encoded).not.toContain(TRANSCRIPT_MARKER);
    expect(turn1Encoded).not.toContain(FINDING_MARKER);
    expect(turn1Encoded).toContain(DIFF_SENTINEL);

    // 2. Continued model turn carrying the unique transcript marker from turn 1.
    const prior = {
      binding: { ...binding },
      turnId: turn1.id,
      model: { ...MODEL_V1 },
      transcript: [{ role: 'assistant' as const, content: TRANSCRIPT_MARKER }],
    };
    const turn2 = makeModelNode('turn-2-continued', [turn1.id], 'continued', MODEL_V1);
    const turn2Outcome = await executeWorkflowModelStep(
      { node: turn2, binding, base, prior, budgetBytes: 100_000, deadline },
      executor,
    );
    expect(turn2Outcome.status).toBe('completed');
    const turn2Encoded = capturedRequests[1]!.context.encodedContext;
    const turn2Payload = decodeTurnContext(turn2Encoded);
    expect(Object.keys(turn2Payload).sort()).toEqual([
      'base',
      'formatVersion',
      'mode',
      'transcript',
    ]);
    expect(turn2Payload.mode).toBe('continued');
    expect(turn2Payload.base).toBe(base.encodedContext);
    expect(turn2Payload.transcript).toEqual([{ role: 'assistant', content: TRANSCRIPT_MARKER }]);
    expect(turn2Encoded).toContain(TRANSCRIPT_MARKER);
    expect(turn2Encoded).not.toContain(FINDING_MARKER);

    // 3. Findings-only turn context receiving only the structured finding record.
    const finding = makeFinding(HEAD_SHA, FINDING_MARKER);
    const findingsOnlyResult = buildWorkflowTurnContext({
      mode: 'findings-only',
      binding,
      base,
      turn: { id: 'turn-3-findings-only', dependsOn: [turn2.id], model: MODEL_V2 },
      findings: { binding, records: [finding] },
      budgetBytes: 100_000,
    });
    const findingsOnlyPayload = decodeTurnContext(findingsOnlyResult.encodedContext);
    expect(Object.keys(findingsOnlyPayload).sort()).toEqual([
      'base',
      'findings',
      'formatVersion',
      'mode',
    ]);
    expect(findingsOnlyPayload.mode).toBe('findings-only');
    expect(findingsOnlyPayload.base).toBe(base.encodedContext);
    expect(findingsOnlyPayload.transcript).toBeUndefined();
    expect(findingsOnlyPayload.findings).toEqual([{ ...finding, status: 'open' }]);
    expect(findingsOnlyResult.encodedContext).toContain(FINDING_MARKER);
    expect(findingsOnlyResult.encodedContext).not.toContain(TRANSCRIPT_MARKER);

    // 4. Fresh sibling model turn started directly from the original base.
    const sibling = makeModelNode('turn-4-fresh-sibling', [], 'fresh', MODEL_V2);
    const siblingOutcome = await executeWorkflowModelStep(
      { node: sibling, binding, base, budgetBytes: 100_000, deadline },
      executor,
    );
    expect(siblingOutcome.status).toBe('completed');
    const siblingEncoded = capturedRequests[2]!.context.encodedContext;
    const siblingPayload = decodeTurnContext(siblingEncoded);
    expect(Object.keys(siblingPayload).sort()).toEqual(['base', 'formatVersion', 'mode']);
    expect(siblingPayload.mode).toBe('fresh');
    expect(siblingPayload.base).toBe(base.encodedContext);
    expect(siblingEncoded).not.toContain(TRANSCRIPT_MARKER);
    expect(siblingEncoded).not.toContain(FINDING_MARKER);
    expect(siblingEncoded).toBe(turn1Encoded);

    // The decoded base inside every payload remains free of turn markers.
    for (const payload of [turn1Payload, turn2Payload, findingsOnlyPayload, siblingPayload]) {
      const encodedBase = payload.base as string;
      const decodedBase = decodeBaseContext(encodedBase);
      expect(decodedBase.diff).toBe(DIFF_SENTINEL);
      expect((decodedBase.binding as Record<string, unknown>).runId).toBe(RUN_ID_A);
      expect(encodedBase).not.toContain(TRANSCRIPT_MARKER);
      expect(encodedBase).not.toContain(FINDING_MARKER);
    }

    expect(executor).toHaveBeenCalledTimes(3);
    expect(base).toEqual(baseSnapshot);
  });

  it('isolates a second run at the same head SHA and rejects cross-run reuse', async () => {
    const bindingA = { tenantId: TENANT_ID, runId: RUN_ID_A, headSha: HEAD_SHA };
    const bindingB = { tenantId: TENANT_ID, runId: RUN_ID_B, headSha: HEAD_SHA };
    const baseA = createBaseContext(RUN_ID_A, SNAPSHOT_ID_A);
    const baseB = createBaseContext(RUN_ID_B, SNAPSHOT_ID_B);
    const baseASnapshot = structuredClone(baseA);
    const baseBSnapshot = structuredClone(baseB);
    const deadline = Date.now() + 5000;

    const priorFromA = {
      binding: bindingA,
      turnId: 'turn-1-fresh',
      model: MODEL_V1,
      transcript: [{ role: 'assistant' as const, content: TRANSCRIPT_MARKER }],
    };
    const findingFromA = makeFinding(HEAD_SHA, FINDING_MARKER);

    const executor = vi.fn(async (request: SyntheticTurnRequest) =>
      makeSyntheticResult(bindingB, request.nodeId, request.model),
    );

    // Run B cannot reuse run A's base, transcript, or findings at the same head SHA.
    await expect(
      executeWorkflowModelStep(
        {
          node: makeModelNode('run-b-fresh', [], 'fresh', MODEL_V1),
          binding: bindingB,
          base: baseA,
          budgetBytes: 100_000,
          deadline,
        },
        executor,
      ),
    ).rejects.toThrow('binding_mismatch');

    await expect(
      executeWorkflowModelStep(
        {
          node: makeModelNode('run-b-continued', ['turn-1-fresh'], 'continued', MODEL_V1),
          binding: bindingB,
          base: baseB,
          prior: priorFromA,
          budgetBytes: 100_000,
          deadline,
        },
        executor,
      ),
    ).rejects.toThrow('predecessor_mismatch');

    expect(() =>
      buildWorkflowTurnContext({
        mode: 'findings-only',
        binding: bindingB,
        base: baseB,
        turn: { id: 'run-b-findings', dependsOn: ['turn-1-fresh'], model: MODEL_V1 },
        findings: { binding: bindingA, records: [findingFromA] },
        budgetBytes: 100_000,
      }),
    ).toThrow('binding_mismatch');

    expect(executor).not.toHaveBeenCalled();

    // Run B's own fresh turn succeeds with its own base and no markers from run A.
    const captured: SyntheticTurnRequest[] = [];
    const runBExecutor = vi.fn(async (request: SyntheticTurnRequest) => {
      captured.push(request);
      return makeSyntheticResult(bindingB, request.nodeId, request.model);
    });
    const outcome = await executeWorkflowModelStep(
      {
        node: makeModelNode('run-b-fresh', [], 'fresh', MODEL_V1),
        binding: bindingB,
        base: baseB,
        budgetBytes: 100_000,
        deadline,
      },
      runBExecutor,
    );
    expect(outcome.status).toBe('completed');
    const payloadB = decodeTurnContext(captured[0]!.context.encodedContext);
    expect(payloadB.mode).toBe('fresh');
    expect(
      (decodeBaseContext(payloadB.base as string).binding as Record<string, unknown>).runId,
    ).toBe(RUN_ID_B);
    expect(captured[0]!.context.encodedContext).not.toContain(TRANSCRIPT_MARKER);
    expect(captured[0]!.context.encodedContext).not.toContain(FINDING_MARKER);

    expect(baseA).toEqual(baseASnapshot);
    expect(baseB).toEqual(baseBSnapshot);
  });

  it('rejects continuation when the model revision changes and keeps the base unchanged', async () => {
    const binding = { tenantId: TENANT_ID, runId: RUN_ID_A, headSha: HEAD_SHA };
    const base = createBaseContext(RUN_ID_A, SNAPSHOT_ID_A);
    const baseSnapshot = structuredClone(base);
    const deadline = Date.now() + 5000;
    const prior = {
      binding,
      turnId: 'turn-1-fresh',
      model: MODEL_V1,
      transcript: [{ role: 'assistant' as const, content: TRANSCRIPT_MARKER }],
    };
    const executor = vi.fn(async (request: SyntheticTurnRequest) =>
      makeSyntheticResult(binding, request.nodeId, request.model),
    );

    const changedRevisionNode = makeModelNode(
      'turn-2-revision-change',
      ['turn-1-fresh'],
      'continued',
      MODEL_V2,
    );
    await expect(
      executeWorkflowModelStep(
        { node: changedRevisionNode, binding, base, prior, budgetBytes: 100_000, deadline },
        executor,
      ),
    ).rejects.toThrow('predecessor_mismatch');
    expect(executor).not.toHaveBeenCalled();

    expect(() =>
      buildWorkflowTurnContext({
        mode: 'continued',
        binding,
        base,
        turn: { id: 'turn-2-revision-change', dependsOn: ['turn-1-fresh'], model: MODEL_V2 },
        prior,
        budgetBytes: 100_000,
      }),
    ).toThrow('predecessor_mismatch');

    expect(base).toEqual(baseSnapshot);
  });

  it('keeps serialized contexts intact when predecessor records are mutated afterwards', () => {
    const binding = { tenantId: TENANT_ID, runId: RUN_ID_A, headSha: HEAD_SHA };
    const base = createBaseContext(RUN_ID_A, SNAPSHOT_ID_A);
    const baseSnapshot = structuredClone(base);

    const prior = {
      binding: { ...binding },
      turnId: 'turn-1-fresh',
      model: { ...MODEL_V1 },
      transcript: [{ role: 'assistant' as const, content: TRANSCRIPT_MARKER }],
    };
    const findingsInput = {
      binding: { ...binding },
      records: [makeFinding(HEAD_SHA, FINDING_MARKER)],
    };

    const continuedBefore = buildWorkflowTurnContext({
      mode: 'continued',
      binding,
      base,
      turn: { id: 'turn-2-continued', dependsOn: ['turn-1-fresh'], model: MODEL_V1 },
      prior,
      budgetBytes: 100_000,
    });
    const findingsBefore = buildWorkflowTurnContext({
      mode: 'findings-only',
      binding,
      base,
      turn: { id: 'turn-3-findings-only', dependsOn: ['turn-2-continued'], model: MODEL_V2 },
      findings: findingsInput,
      budgetBytes: 100_000,
    });

    // Mutate predecessor records in place after serialization.
    const mutatedTranscript = 'mutated-transcript-after-serialization';
    const mutatedFinding = 'mutated-finding-after-serialization';
    prior.transcript[0]!.content = mutatedTranscript;
    findingsInput.records[0]!.body = mutatedFinding;

    // Previously serialized outputs remain unchanged.
    expect(decodeTurnContext(continuedBefore.encodedContext).transcript).toEqual([
      { role: 'assistant', content: TRANSCRIPT_MARKER },
    ]);
    expect(continuedBefore.encodedContext).not.toContain(mutatedTranscript);
    expect(decodeTurnContext(findingsBefore.encodedContext).findings).toEqual([
      { ...makeFinding(HEAD_SHA, FINDING_MARKER), status: 'open' },
    ]);
    expect(findingsBefore.encodedContext).not.toContain(mutatedFinding);

    // Mutating pinned metadata on predecessor records causes subsequent builds to fail.
    prior.model.modelRevision = 'v2';
    expect(() =>
      buildWorkflowTurnContext({
        mode: 'continued',
        binding,
        base,
        turn: { id: 'turn-2-continued', dependsOn: ['turn-1-fresh'], model: MODEL_V1 },
        prior,
        budgetBytes: 100_000,
      }),
    ).toThrow('predecessor_mismatch');

    findingsInput.binding.runId = RUN_ID_B;
    expect(() =>
      buildWorkflowTurnContext({
        mode: 'findings-only',
        binding,
        base,
        turn: { id: 'turn-3-findings-only', dependsOn: ['turn-2-continued'], model: MODEL_V2 },
        findings: findingsInput,
        budgetBytes: 100_000,
      }),
    ).toThrow('binding_mismatch');

    expect(base).toEqual(baseSnapshot);
  });

  it('leaves the reusable base untouched across rejected mode transitions', async () => {
    const binding = { tenantId: TENANT_ID, runId: RUN_ID_A, headSha: HEAD_SHA };
    const base = createBaseContext(RUN_ID_A, SNAPSHOT_ID_A);
    const baseSnapshot = structuredClone(base);
    const deadline = Date.now() + 5000;
    const prior = {
      binding,
      turnId: 'turn-1-fresh',
      model: MODEL_V1,
      transcript: [{ role: 'assistant' as const, content: TRANSCRIPT_MARKER }],
    };
    const finding = makeFinding(HEAD_SHA, FINDING_MARKER);
    const executor = vi.fn(async (request: SyntheticTurnRequest) =>
      makeSyntheticResult(binding, request.nodeId, request.model),
    );

    const freshBefore = buildWorkflowTurnContext({
      mode: 'fresh',
      binding,
      base,
      turn: { id: 'fresh-check', dependsOn: [], model: MODEL_V1 },
      budgetBytes: 100_000,
    });

    // Fresh turn with prior material must be rejected before execution.
    await expect(
      executeWorkflowModelStep(
        {
          node: makeModelNode('fresh-with-prior', ['turn-1-fresh'], 'fresh', MODEL_V1),
          binding,
          base,
          prior,
          budgetBytes: 100_000,
          deadline,
        },
        executor,
      ),
    ).rejects.toThrow('unexpected_prior');

    // Continued turn with missing or ambiguous predecessor dependencies must be rejected.
    for (const dependsOn of [[], ['other'], ['turn-1-fresh', 'other']]) {
      await expect(
        executeWorkflowModelStep(
          {
            node: makeModelNode('bad-continued', dependsOn, 'continued', MODEL_V1),
            binding,
            base,
            prior,
            budgetBytes: 100_000,
            deadline,
          },
          executor,
        ),
      ).rejects.toThrow('predecessor_mismatch');
    }

    // Findings-only must reject transcripts and head mismatches.
    expect(() =>
      buildWorkflowTurnContext({
        mode: 'findings-only',
        binding,
        base,
        turn: { id: 'findings-with-transcript', dependsOn: ['turn-1-fresh'], model: MODEL_V2 },
        findings: { binding, records: [finding], transcript: prior.transcript },
        budgetBytes: 100_000,
      } as never),
    ).toThrow();

    expect(() =>
      buildWorkflowTurnContext({
        mode: 'findings-only',
        binding,
        base,
        turn: { id: 'findings-wrong-head', dependsOn: ['turn-1-fresh'], model: MODEL_V2 },
        findings: { binding, records: [makeFinding(BASE_SHA, FINDING_MARKER)] },
        budgetBytes: 100_000,
      }),
    ).toThrow('binding_mismatch');

    expect(executor).not.toHaveBeenCalled();

    // The reusable base object, digest, and fresh-mode output are unchanged.
    expect(base).toEqual(baseSnapshot);
    expect(Buffer.byteLength(base.encodedContext)).toBe(baseSnapshot.byteLength);
    expect(digest(base.encodedContext)).toBe(baseSnapshot.contextHash);
    expect(
      buildWorkflowTurnContext({
        mode: 'fresh',
        binding,
        base,
        turn: { id: 'fresh-check', dependsOn: [], model: MODEL_V1 },
        budgetBytes: 100_000,
      }),
    ).toEqual(freshBefore);
  });
});
