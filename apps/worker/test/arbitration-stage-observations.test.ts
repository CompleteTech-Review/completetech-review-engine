import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowDocumentSchema,
  type Finding,
  type ModelVote,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import {
  createArbitratorHandler,
  type WorkflowArbitratorOptions,
  type WorkflowArbitratorOutput,
} from '../src/workflow-arbitrator-dispatch.js';
import type { WorkflowNodeHandlers } from '../src/workflow-node-dispatch.js';
import {
  dispatchWorkflowNodeWithObservation,
  type WorkflowStageObservation,
} from '../src/workflow-stage-observations.js';

const HEAD_SHA = 'a'.repeat(40);
const OTHER_HEAD_SHA = 'b'.repeat(40);
const DIGEST = 'c'.repeat(64);
const STALE_DIGEST = 'd'.repeat(64);
const ADMITTED_EVENT = { type: 'pull_request' as const, admitted: true as const };
const ARBITRATOR = { agent: 'arbiter-one', manifestVersion: '1.0.0' };
const RUN = { tenantId: 'tenant-arbitration', runId: 'run-arbitration-1' };

const VOTE_BODY_CANARY = 'VOTE_RATIONALE_CANARY_DO_NOT_OBSERVE_111';
const FINDING_BODY_CANARY = 'FINDING_BODY_CANARY_DO_NOT_OBSERVE_222';
const EVIDENCE_CONTENT_CANARY = 'EVIDENCE_CONTENT_CANARY_DO_NOT_OBSERVE_333';

const copyOutput = (value: unknown): unknown => deserialize(serialize(value));

const tickClock = (...times: number[]) => {
  let index = 0;
  return () => {
    const value = times[index];
    index += 1;
    if (value === undefined) throw new Error('clock exhausted');
    return value;
  };
};

function makeDocument(options?: { withVerifier?: boolean }): WorkflowDocument {
  const withVerifier = options?.withVerifier ?? true;
  const arbitratorDeps = withVerifier
    ? ['primary', 'challenger', 'verifier']
    : ['primary', 'challenger'];
  const nodes: WorkflowDocument['nodes'] = [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'primary',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: {
        agent: 'primary-agent',
        manifestVersion: '1.0.0',
        timeoutMs: 30_000,
        maxCostMicrousd: 1_000,
      },
    },
    {
      id: 'challenger',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: {
        agent: 'challenger-agent',
        manifestVersion: '1.0.0',
        timeoutMs: 30_000,
        maxCostMicrousd: 1_000,
      },
    },
    {
      id: 'unrelated',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: {
        agent: 'unrelated-agent',
        manifestVersion: '1.0.0',
        timeoutMs: 30_000,
        maxCostMicrousd: 1_000,
      },
    },
    ...(withVerifier
      ? [
          {
            id: 'verifier',
            type: 'specialist_agent' as const,
            dependsOn: ['start'],
            config: {
              agent: 'verifier-agent',
              manifestVersion: '1.0.0',
              timeoutMs: 30_000,
              maxCostMicrousd: 1_000,
            },
          },
        ]
      : []),
    {
      id: 'arbiter',
      type: 'arbitrator',
      dependsOn: arbitratorDeps,
      config: {
        agent: ARBITRATOR.agent,
        manifestVersion: ARBITRATOR.manifestVersion,
        timeoutMs: 30_000,
        maxCostMicrousd: 1_000,
      },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: ['arbiter', 'unrelated'],
      config: {},
    },
  ];
  return WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: 'arbitrator-dispatch-test',
    version: 1,
    nodes,
  });
}

function makeLedger(
  document: WorkflowDocument,
  records: WorkflowCompletionLedger['records'],
  contentDigest = DIGEST,
): WorkflowCompletionLedger {
  return {
    key: document.key,
    version: document.version,
    contentDigest,
    records,
  };
}

function makeFinding(overrides?: Partial<Finding>): Finding {
  return {
    id: 'finding-1',
    fingerprint: 'fp-1',
    agentId: 'primary-agent',
    title: 'Reproduced blocker',
    body: FINDING_BODY_CANARY,
    severity: 'blocker',
    evidenceLevel: 'test_reproduced',
    confidence: 0.95,
    file: 'src/app.ts',
    line: 10,
    status: 'open',
    headSha: HEAD_SHA,
    ...overrides,
  };
}

function makeVote(overrides?: Partial<ModelVote>): ModelVote {
  return {
    agentId: 'challenger-agent',
    findingId: 'finding-1',
    vote: 'disagree',
    rationale: VOTE_BODY_CANARY,
    ...overrides,
  };
}

function makeVerifier(overrides?: Record<string, unknown>) {
  return {
    findingId: 'finding-1',
    headSha: HEAD_SHA,
    agentId: 'verifier-agent',
    vendor: 'anthropic',
    tier: 'verifier',
    verdict: 'confirmed',
    evidenceLevel: 'test_reproduced',
    evidenceRef: 's3://evidence/run-1/verifier-1.json',
    ...overrides,
  };
}

function readyRecords(withVerifier: boolean): WorkflowCompletionLedger['records'] {
  return [
    { nodeId: 'start', status: 'succeeded' },
    { nodeId: 'primary', status: 'succeeded' },
    { nodeId: 'challenger', status: 'succeeded' },
    { nodeId: 'unrelated', status: 'succeeded' },
    ...(withVerifier ? [{ nodeId: 'verifier', status: 'succeeded' as const }] : []),
  ];
}

function spyArbitratorHandler(options: WorkflowArbitratorOptions) {
  const real = createArbitratorHandler(options);
  const spy = vi.fn(real.arbitrator!);
  const handlers: WorkflowNodeHandlers = { arbitrator: spy };
  return { handlers, spy };
}

function assertBoundedObservation(observation: WorkflowStageObservation | undefined) {
  expect(observation).toBeDefined();
  expect(Object.keys(observation!).sort()).toEqual([
    'finishedAt',
    'node',
    'run',
    'startedAt',
    'status',
    'workflow',
  ]);
  const serialized = JSON.stringify(observation);
  expect(serialized).not.toContain(VOTE_BODY_CANARY);
  expect(serialized).not.toContain(FINDING_BODY_CANARY);
  expect(serialized).not.toContain(EVIDENCE_CONTENT_CANARY);
  expect(serialized).not.toContain('s3://evidence/run-1/');
}

describe('arbitration stage observations', () => {
  it('records bounded execution metadata for a resolved dispute separately from its veto decision', async () => {
    const document = makeDocument({ withVerifier: true });
    const { handlers, spy } = spyArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
        verifierNodeId: 'verifier',
      },
    });

    const observed = await dispatchWorkflowNodeWithObservation(
      {
        document,
        contentDigest: DIGEST,
        ledger: makeLedger(document, readyRecords(true)),
        nodeId: 'arbiter',
        event: ADMITTED_EVENT,
        outputs: {
          start: ADMITTED_EVENT,
          primary: {
            producerVendor: 'openai',
            finding: makeFinding(),
            evidenceRefs: ['s3://evidence/run-1/finding-1.json'],
            evidenceContent: EVIDENCE_CONTENT_CANARY,
          },
          challenger: {
            headSha: HEAD_SHA,
            vote: makeVote(),
            evidenceRefs: ['s3://evidence/run-1/vote-1.json'],
          },
          verifier: {
            verifier: makeVerifier(),
            evidenceContent: EVIDENCE_CONTENT_CANARY,
          },
          unrelated: {
            headSha: HEAD_SHA,
            vote: makeVote({ agentId: 'unrelated-agent', vote: 'agree' }),
          },
        },
        copyOutput,
        handlers,
      },
      RUN,
      tickClock(100, 125),
    );

    expect(spy).toHaveBeenCalledTimes(1);

    // Dispatch execution outcome.
    expect(observed.result.kind).toBe('executed');
    if (observed.result.kind !== 'executed' || observed.result.outcome !== 'succeeded') {
      throw new Error('Expected succeeded dispatch');
    }
    expect(observed.result.record).toEqual({ nodeId: 'arbiter', status: 'succeeded' });

    // Arbitration product decision checked separately from dispatch execution status.
    const output = observed.result.output as WorkflowArbitratorOutput;
    expect(output.decision).toMatchObject({
      outcome: 'veto',
      reason: 'reproduced_blocker',
      consensusOutcome: 'accepted',
    });
    expect(output.unresolvedHumanReview).toBe(false);
    expect(output.evidenceRefs).toEqual([
      's3://evidence/run-1/finding-1.json',
      's3://evidence/run-1/verifier-1.json',
      's3://evidence/run-1/vote-1.json',
    ]);

    // Stage observation matches the dispatch contract and omits vote bodies and evidence contents.
    assertBoundedObservation(observed.observation);
    expect(observed.observation).toEqual({
      run: RUN,
      workflow: { key: document.key, version: document.version, contentDigest: DIGEST },
      node: { id: 'arbiter', type: 'arbitrator' },
      startedAt: 100,
      finishedAt: 125,
      status: 'succeeded',
    });
  });

  it('records succeeded execution for unresolved human_review while preserving unresolvedHumanReview separately', async () => {
    const document = makeDocument({ withVerifier: false });
    const { handlers, spy } = spyArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
      },
    });

    const observed = await dispatchWorkflowNodeWithObservation(
      {
        document,
        contentDigest: DIGEST,
        ledger: makeLedger(document, readyRecords(false)),
        nodeId: 'arbiter',
        event: ADMITTED_EVENT,
        outputs: {
          start: ADMITTED_EVENT,
          primary: {
            producerVendor: 'openai',
            finding: makeFinding(),
            evidenceRefs: ['s3://evidence/run-1/finding-1.json'],
            evidenceContent: EVIDENCE_CONTENT_CANARY,
          },
          challenger: {
            headSha: HEAD_SHA,
            vote: makeVote(),
            evidenceRefs: ['s3://evidence/run-1/vote-1.json'],
          },
          unrelated: { note: 'unrelated' },
        },
        copyOutput,
        handlers,
      },
      RUN,
      tickClock(200, 218),
    );

    expect(spy).toHaveBeenCalledTimes(1);

    // Node execution succeeded even though arbitration could not resolve the dispute.
    expect(observed.result.kind).toBe('executed');
    if (observed.result.kind !== 'executed' || observed.result.outcome !== 'succeeded') {
      throw new Error('Expected succeeded dispatch');
    }
    expect(observed.result.record).toEqual({ nodeId: 'arbiter', status: 'succeeded' });

    const output = observed.result.output as WorkflowArbitratorOutput;
    expect(output.decision).toMatchObject({
      outcome: 'human_review',
      reason: 'verifier_evidence_missing',
      consensusOutcome: 'inconclusive',
    });
    expect(output.unresolvedHumanReview).toBe(true);

    assertBoundedObservation(observed.observation);
    expect(observed.observation).toEqual({
      run: RUN,
      workflow: { key: document.key, version: document.version, contentDigest: DIGEST },
      node: { id: 'arbiter', type: 'arbitrator' },
      startedAt: 200,
      finishedAt: 218,
      status: 'succeeded',
    });
  });

  it.each([
    {
      name: 'verifier head mismatch',
      verifier: () => makeVerifier({ headSha: OTHER_HEAD_SHA }),
    },
    {
      name: 'verifier finding mismatch',
      verifier: () => makeVerifier({ findingId: 'finding-other' }),
    },
    {
      name: 'malformed verifier evidence',
      verifier: () => ({ ...makeVerifier(), evidenceRef: ` ${EVIDENCE_CONTENT_CANARY} ` }),
    },
  ])(
    'records failed execution status without leaking vote or evidence contents on $name',
    async ({ verifier }) => {
      const document = makeDocument({ withVerifier: true });
      const { handlers, spy } = spyArbitratorHandler({
        arbitrator: ARBITRATOR,
        headSha: HEAD_SHA,
        sources: {
          findingNodeId: 'primary',
          voteNodeIds: ['challenger'],
          verifierNodeId: 'verifier',
        },
      });

      const observed = await dispatchWorkflowNodeWithObservation(
        {
          document,
          contentDigest: DIGEST,
          ledger: makeLedger(document, readyRecords(true)),
          nodeId: 'arbiter',
          event: ADMITTED_EVENT,
          outputs: {
            start: ADMITTED_EVENT,
            primary: {
              producerVendor: 'openai',
              finding: makeFinding(),
              evidenceRefs: ['s3://evidence/run-1/finding-1.json'],
              evidenceContent: EVIDENCE_CONTENT_CANARY,
            },
            challenger: {
              headSha: HEAD_SHA,
              vote: makeVote(),
              evidenceRefs: ['s3://evidence/run-1/vote-1.json'],
            },
            verifier: {
              verifier: verifier(),
              evidenceContent: EVIDENCE_CONTENT_CANARY,
            },
            unrelated: {},
          },
          copyOutput,
          handlers,
        },
        RUN,
        tickClock(300, 312),
      );

      expect(spy).toHaveBeenCalledTimes(1);
      expect(observed.result).toEqual({
        kind: 'executed',
        record: { nodeId: 'arbiter', status: 'failed' },
        outcome: 'handler_failed',
      });

      assertBoundedObservation(observed.observation);
      expect(observed.observation).toEqual({
        run: RUN,
        workflow: { key: document.key, version: document.version, contentDigest: DIGEST },
        node: { id: 'arbiter', type: 'arbitrator' },
        startedAt: 300,
        finishedAt: 312,
        status: 'failed',
      });

      const fullSerialized = JSON.stringify(observed);
      expect(fullSerialized).not.toContain(VOTE_BODY_CANARY);
      expect(fullSerialized).not.toContain(FINDING_BODY_CANARY);
      expect(fullSerialized).not.toContain(EVIDENCE_CONTENT_CANARY);
    },
  );

  it('replays from committed progress without running the arbitrator handler or emitting a second observation', async () => {
    const document = makeDocument({ withVerifier: true });
    const { handlers, spy } = spyArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
        verifierNodeId: 'verifier',
      },
    });
    const baseInput = {
      document,
      contentDigest: DIGEST,
      nodeId: 'arbiter',
      event: ADMITTED_EVENT,
      outputs: {
        start: ADMITTED_EVENT,
        primary: {
          producerVendor: 'openai',
          finding: makeFinding(),
          evidenceRefs: ['s3://evidence/run-1/finding-1.json'],
        },
        challenger: {
          headSha: HEAD_SHA,
          vote: makeVote(),
          evidenceRefs: ['s3://evidence/run-1/vote-1.json'],
        },
        verifier: {
          verifier: makeVerifier(),
        },
        unrelated: {},
      },
      copyOutput,
      handlers,
    };

    const first = await dispatchWorkflowNodeWithObservation(
      { ...baseInput, ledger: makeLedger(document, readyRecords(true)) },
      RUN,
      tickClock(400, 410),
    );
    expect(first.result.kind).toBe('executed');
    expect(first.observation?.status).toBe('succeeded');
    expect(spy).toHaveBeenCalledTimes(1);

    if (first.result.kind !== 'executed') throw new Error('Expected executed dispatch');
    const committedLedger = makeLedger(document, [...readyRecords(true), first.result.record]);

    const replayed = await dispatchWorkflowNodeWithObservation(
      { ...baseInput, ledger: committedLedger },
      RUN,
      tickClock(500),
    );
    expect(replayed).toEqual({ result: { kind: 'already_completed', nodeId: 'arbiter' } });
    expect(replayed.observation).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('rejects a stale digest without invoking the handler or emitting an observation', async () => {
    const document = makeDocument({ withVerifier: true });
    const { handlers, spy } = spyArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
        verifierNodeId: 'verifier',
      },
    });

    await expect(
      dispatchWorkflowNodeWithObservation(
        {
          document,
          contentDigest: DIGEST,
          ledger: makeLedger(document, readyRecords(true), STALE_DIGEST),
          nodeId: 'arbiter',
          event: ADMITTED_EVENT,
          outputs: {
            start: ADMITTED_EVENT,
            primary: { producerVendor: 'openai', finding: makeFinding() },
            challenger: { headSha: HEAD_SHA, vote: makeVote() },
            verifier: { verifier: makeVerifier() },
            unrelated: {},
          },
          copyOutput,
          handlers,
        },
        RUN,
        tickClock(600, 610),
      ),
    ).rejects.toThrow();

    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects unmet dependencies without invoking the handler or emitting an observation', async () => {
    const document = makeDocument({ withVerifier: true });
    const { handlers, spy } = spyArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
        verifierNodeId: 'verifier',
      },
    });

    const missingVerifierRecords = readyRecords(false);

    await expect(
      dispatchWorkflowNodeWithObservation(
        {
          document,
          contentDigest: DIGEST,
          ledger: makeLedger(document, missingVerifierRecords),
          nodeId: 'arbiter',
          event: ADMITTED_EVENT,
          outputs: {
            start: ADMITTED_EVENT,
            primary: { producerVendor: 'openai', finding: makeFinding() },
            challenger: { headSha: HEAD_SHA, vote: makeVote() },
            unrelated: {},
          },
          copyOutput,
          handlers,
        },
        RUN,
        tickClock(700, 710),
      ),
    ).rejects.toThrow('Workflow node is not ready');

    expect(spy).not.toHaveBeenCalled();
  });
});
