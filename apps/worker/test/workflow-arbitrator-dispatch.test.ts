import { deserialize, serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';
import {
  WorkflowDocumentSchema,
  type Finding,
  type ModelVote,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import {
  createArbitratorHandler,
  type WorkflowArbitratorOutput,
} from '../src/workflow-arbitrator-dispatch.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const HEAD_SHA = 'a'.repeat(40);
const OTHER_HEAD_SHA = 'b'.repeat(40);
const DIGEST = 'c'.repeat(64);
const ADMITTED_EVENT = { type: 'pull_request' as const, admitted: true as const };
const ARBITRATOR = { agent: 'arbiter-one', manifestVersion: '1.0.0' };
const RAW_SECRET = 'RAW_MODEL_OUTPUT_LEAK_CANARY_987654';

const copyOutput = (value: unknown): unknown => deserialize(serialize(value));

function makeDocument(options?: {
  withVerifier?: boolean;
  arbitratorAgent?: string;
  arbitratorVersion?: string;
}): WorkflowDocument {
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
        agent: options?.arbitratorAgent ?? ARBITRATOR.agent,
        manifestVersion: options?.arbitratorVersion ?? ARBITRATOR.manifestVersion,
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
): WorkflowCompletionLedger {
  return {
    key: document.key,
    version: document.version,
    contentDigest: DIGEST,
    records,
  };
}

function makeFinding(overrides?: Partial<Finding>): Finding {
  return {
    id: 'finding-1',
    fingerprint: 'fp-1',
    agentId: 'primary-agent',
    title: 'Reproduced blocker',
    body: 'Reproduced in isolation.',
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
    rationale: 'Could not confirm locally.',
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

describe('offline workflow arbitrator dispatch', () => {
  it('dispatches a pinned arbitrator node with matching evidence and returns veto with evidence references', async () => {
    const document = makeDocument({ withVerifier: true });
    const handler = createArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
        verifierNodeId: 'verifier',
      },
    });

    const result = await dispatchWorkflowNode({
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
        },
        challenger: {
          headSha: HEAD_SHA,
          vote: makeVote(),
          evidenceRefs: ['s3://evidence/run-1/vote-1.json'],
        },
        verifier: {
          verifier: makeVerifier(),
        },
        unrelated: {
          headSha: HEAD_SHA,
          vote: makeVote({ agentId: 'unrelated-agent', vote: 'agree' }),
        },
      },
      copyOutput,
      handlers: handler,
    });

    expect(result.kind).toBe('executed');
    if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
      throw new Error('Expected succeeded dispatch');
    }
    expect(result.record).toEqual({ nodeId: 'arbiter', status: 'succeeded' });

    const output = result.output as WorkflowArbitratorOutput;
    expect(output.arbitrator).toEqual(ARBITRATOR);
    expect(output.headSha).toBe(HEAD_SHA);
    expect(output.unresolvedHumanReview).toBe(false);
    expect(output.decision).toEqual({
      findingId: 'finding-1',
      headSha: HEAD_SHA,
      severity: 'blocker',
      evidenceLevel: 'test_reproduced',
      dissentingAgentIds: ['challenger-agent'],
      outcome: 'veto',
      reason: 'reproduced_blocker',
      consensusOutcome: 'accepted',
      verifier: makeVerifier(),
    });
    expect(output.evidenceRefs).toEqual([
      's3://evidence/run-1/finding-1.json',
      's3://evidence/run-1/verifier-1.json',
      's3://evidence/run-1/vote-1.json',
    ]);
    expect(output.sources).toEqual({
      findingNodeId: 'primary',
      voteNodeIds: ['challenger'],
      verifierNodeId: 'verifier',
    });
  });

  it('preserves human_review as unresolved product work when verification is missing', async () => {
    const document = makeDocument({ withVerifier: false });
    const handler = createArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
      },
    });

    const result = await dispatchWorkflowNode({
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
        },
        challenger: {
          headSha: HEAD_SHA,
          vote: makeVote(),
          evidenceRefs: ['s3://evidence/run-1/vote-1.json'],
        },
        unrelated: { note: 'unrelated' },
      },
      copyOutput,
      handlers: handler,
    });

    expect(result.kind).toBe('executed');
    if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
      throw new Error('Expected succeeded dispatch');
    }
    const output = result.output as WorkflowArbitratorOutput;
    expect(output.decision).toEqual({
      findingId: 'finding-1',
      headSha: HEAD_SHA,
      severity: 'blocker',
      evidenceLevel: 'test_reproduced',
      dissentingAgentIds: ['challenger-agent'],
      outcome: 'human_review',
      reason: 'verifier_evidence_missing',
      consensusOutcome: 'inconclusive',
    });
    expect(output.unresolvedHumanReview).toBe(true);
    expect(output.evidenceRefs).toEqual([
      's3://evidence/run-1/finding-1.json',
      's3://evidence/run-1/vote-1.json',
    ]);
  });

  it('refuses a wrong run head on finding, vote, or verifier before invoking the policy', async () => {
    const document = makeDocument({ withVerifier: true });
    const handler = createArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
        verifierNodeId: 'verifier',
      },
    });

    const cases = [
      {
        name: 'finding head mismatch',
        outputs: {
          start: ADMITTED_EVENT,
          primary: { producerVendor: 'openai', finding: makeFinding({ headSha: OTHER_HEAD_SHA }) },
          challenger: { headSha: HEAD_SHA, vote: makeVote() },
          verifier: { verifier: makeVerifier() },
          unrelated: {},
        },
      },
      {
        name: 'vote head mismatch',
        outputs: {
          start: ADMITTED_EVENT,
          primary: { producerVendor: 'openai', finding: makeFinding() },
          challenger: { headSha: OTHER_HEAD_SHA, vote: makeVote() },
          verifier: { verifier: makeVerifier() },
          unrelated: {},
        },
      },
      {
        name: 'verifier head mismatch',
        outputs: {
          start: ADMITTED_EVENT,
          primary: { producerVendor: 'openai', finding: makeFinding() },
          challenger: { headSha: HEAD_SHA, vote: makeVote() },
          verifier: { verifier: makeVerifier({ headSha: OTHER_HEAD_SHA }) },
          unrelated: {},
        },
      },
    ];

    for (const testCase of cases) {
      const result = await dispatchWorkflowNode({
        document,
        contentDigest: DIGEST,
        ledger: makeLedger(document, readyRecords(true)),
        nodeId: 'arbiter',
        event: ADMITTED_EVENT,
        outputs: testCase.outputs,
        copyOutput,
        handlers: handler,
      });
      expect(result, testCase.name).toEqual({
        kind: 'executed',
        record: { nodeId: 'arbiter', status: 'failed' },
        outcome: 'handler_failed',
      });
    }
  });

  it('refuses a non-dependency node posing as the vote source', async () => {
    const document = makeDocument({ withVerifier: true });
    const handler = createArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['unrelated'],
        verifierNodeId: 'verifier',
      },
    });

    const result = await dispatchWorkflowNode({
      document,
      contentDigest: DIGEST,
      ledger: makeLedger(document, readyRecords(true)),
      nodeId: 'arbiter',
      event: ADMITTED_EVENT,
      outputs: {
        start: ADMITTED_EVENT,
        primary: { producerVendor: 'openai', finding: makeFinding() },
        challenger: { headSha: HEAD_SHA, vote: makeVote() },
        verifier: { verifier: makeVerifier() },
        unrelated: { headSha: HEAD_SHA, vote: makeVote({ agentId: 'unrelated-agent' }) },
      },
      copyOutput,
      handlers: handler,
    });

    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'arbiter', status: 'failed' },
      outcome: 'handler_failed',
    });
  });

  it('returns already_completed when replaying a completed arbitrator node', async () => {
    const document = makeDocument({ withVerifier: true });
    const handler = createArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
        verifierNodeId: 'verifier',
      },
    });

    const result = await dispatchWorkflowNode({
      document,
      contentDigest: DIGEST,
      ledger: makeLedger(document, [
        ...readyRecords(true),
        { nodeId: 'arbiter', status: 'succeeded' },
      ]),
      nodeId: 'arbiter',
      event: ADMITTED_EVENT,
      outputs: {},
      copyOutput,
      handlers: handler,
    });

    expect(result).toEqual({ kind: 'already_completed', nodeId: 'arbiter' });
  });

  it('refuses mismatched arbitrator identity and ambiguous source mappings', async () => {
    const document = makeDocument({
      withVerifier: true,
      arbitratorAgent: 'other-arbiter',
    });
    const handler = createArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
        verifierNodeId: 'verifier',
      },
    });

    const result = await dispatchWorkflowNode({
      document,
      contentDigest: DIGEST,
      ledger: makeLedger(document, readyRecords(true)),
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
      handlers: handler,
    });

    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'arbiter', status: 'failed' },
      outcome: 'handler_failed',
    });

    expect(() =>
      createArbitratorHandler({
        arbitrator: ARBITRATOR,
        headSha: HEAD_SHA,
        sources: {
          findingNodeId: 'primary',
          voteNodeIds: ['primary'],
        },
      }),
    ).toThrow('Ambiguous arbitrator source mapping');

    expect(() =>
      createArbitratorHandler({
        arbitrator: ARBITRATOR,
        headSha: HEAD_SHA,
        sources: {
          findingNodeId: 'primary',
          voteNodeIds: ['challenger'],
          verifierNodeId: 'challenger',
        },
      }),
    ).toThrow('Ambiguous arbitrator source mapping');
  });

  it('does not expose raw model output in thrown errors', () => {
    const document = makeDocument({ withVerifier: true });
    const arbiterNode = document.nodes.find((item) => item.id === 'arbiter');
    if (!arbiterNode || arbiterNode.type !== 'arbitrator') {
      throw new Error('Missing arbitrator node');
    }

    const handler = createArbitratorHandler({
      arbitrator: ARBITRATOR,
      headSha: HEAD_SHA,
      sources: {
        findingNodeId: 'primary',
        voteNodeIds: ['challenger'],
        verifierNodeId: 'verifier',
      },
    });

    const expectNoLeak = (fn: () => unknown) => {
      let caught: unknown;
      try {
        fn();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).not.toContain(RAW_SECRET);
      expect(String(caught)).not.toContain(RAW_SECRET);
    };

    // Policy rejection (invalid severity containing raw model output)
    expectNoLeak(() =>
      handler.arbitrator!({
        node: arbiterNode,
        dependencies: {
          primary: {
            producerVendor: 'openai',
            finding: { ...makeFinding(), severity: RAW_SECRET },
            rawModelOutput: RAW_SECRET,
          },
          challenger: {
            headSha: HEAD_SHA,
            vote: makeVote(),
            rawModelOutput: RAW_SECRET,
          },
          verifier: {
            verifier: makeVerifier(),
            rawModelOutput: RAW_SECRET,
          },
        },
      }),
    );

    // Pre-policy validation failure (invalid vote shape containing raw model output)
    expectNoLeak(() =>
      handler.arbitrator!({
        node: arbiterNode,
        dependencies: {
          primary: {
            producerVendor: 'openai',
            finding: makeFinding(),
            rawModelOutput: RAW_SECRET,
          },
          challenger: {
            headSha: HEAD_SHA,
            vote: { ...makeVote(), agentId: ` ${RAW_SECRET} ` },
            rawModelOutput: RAW_SECRET,
          },
          verifier: {
            verifier: makeVerifier(),
            rawModelOutput: RAW_SECRET,
          },
        },
      }),
    );
  });
});
