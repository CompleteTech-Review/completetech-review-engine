import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  DEFAULT_BLOCKING_POLICY,
  mapWorkflowStateToCheck,
  WorkflowDocumentSchema,
  type AgentDecision,
  type BlockingPolicy,
  type CheckConclusion,
  type Finding,
  type MandatoryToolInput,
  type ReviewEvent,
  type ReviewFailureMode,
  type WorkflowState,
} from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';

const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'dispatch-policy-corpus-parity',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'review',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: {
        agent: 'm1-mock-specialist',
        manifestVersion: '1.0.0',
        timeoutMs: 500,
        maxCostMicrousd: 1,
      },
    },
    { id: 'finish', type: 'finish', dependsOn: ['review'], config: {} },
  ],
});
const input = { head, repository: 'fixture/repository', diff: '+ deterministic policy matrix' };

const makeFinding = (
  id: string,
  severity: Finding['severity'],
  evidenceLevel: Finding['evidenceLevel'],
  confidence: number,
  status: Finding['status'] = 'open',
): Finding => ({
  id,
  fingerprint: `fingerprint-${id}`,
  agentId: 'm1-mock-specialist',
  title: `Synthetic ${id}`,
  body: `Synthetic policy parity finding (${severity}, ${evidenceLevel}).`,
  severity,
  evidenceLevel,
  confidence,
  file: 'src/example.ts',
  line: 1,
  status,
  headSha: head,
});

const POLICIES = {
  default: DEFAULT_BLOCKING_POLICY,
  strict_medium: {
    minimumEvidenceLevel: 'static_tool',
    minimumSeverity: 'medium',
    minimumConfidence: 0.6,
  },
  reproduced_only: {
    minimumEvidenceLevel: 'test_reproduced',
    minimumSeverity: 'high',
    minimumConfidence: 0.7,
  },
  runtime_floor: {
    minimumEvidenceLevel: 'runtime_verified',
    minimumSeverity: 'low',
    minimumConfidence: 0.5,
  },
  model_inferred_requested: {
    minimumEvidenceLevel: 'model_inferred',
    minimumSeverity: 'high',
    minimumConfidence: 0.7,
  },
} as const satisfies Record<string, BlockingPolicy>;

type PolicyName = keyof typeof POLICIES;

interface CorpusFixture {
  readonly name: string;
  readonly findings: readonly Finding[];
  readonly mandatoryTools: readonly MandatoryToolInput[];
}

const CORPUS: Record<string, CorpusFixture> = {
  clean: {
    name: 'clean',
    findings: [],
    mandatoryTools: [{ tool: 'sast-scanner', required: true, status: 'passed' }],
  },
  mixed_severity_and_evidence: {
    name: 'mixed_severity_and_evidence',
    findings: [
      makeFinding('f-blocker-inferred', 'blocker', 'model_inferred', 0.99),
      makeFinding('f-medium-static', 'medium', 'static_tool', 0.75),
      makeFinding('f-low-runtime', 'low', 'runtime_verified', 0.95),
    ],
    mandatoryTools: [{ tool: 'sast-scanner', required: true, status: 'passed' }],
  },
  policy_flip_only: {
    name: 'policy_flip_only',
    findings: [
      makeFinding('f-high-static', 'high', 'static_tool', 0.85),
      makeFinding('f-info-inferred', 'info', 'model_inferred', 0.9),
    ],
    mandatoryTools: [{ tool: 'sast-scanner', required: true, status: 'passed' }],
  },
  unresolved_mandatory_tool_advisory: {
    name: 'unresolved_mandatory_tool_advisory',
    findings: [makeFinding('f-medium-inferred', 'medium', 'model_inferred', 0.9)],
    mandatoryTools: [{ tool: 'sast-scanner', required: true, status: 'missing' }],
  },
  unresolved_mandatory_tool_with_policy_flip: {
    name: 'unresolved_mandatory_tool_with_policy_flip',
    findings: [makeFinding('f-medium-static-flip', 'medium', 'static_tool', 0.8)],
    mandatoryTools: [{ tool: 'sast-scanner', required: true, status: 'missing' }],
  },
};

interface MatrixEntry {
  readonly corpus: keyof typeof CORPUS;
  readonly policy: PolicyName;
  readonly failureMode?: ReviewFailureMode;
  readonly mandatoryAgentAffected?: boolean;
  readonly expected: {
    readonly outcome: AgentDecision['outcome'];
    readonly blocking: boolean;
    readonly blockingFindingIds: readonly string[];
    readonly state: WorkflowState;
    readonly checkConclusion: CheckConclusion;
    readonly reviewEvent: ReviewEvent;
    readonly requiresHuman: boolean;
  };
}

const MATRIX: readonly MatrixEntry[] = [
  // Clean baseline stays passing across policies.
  {
    corpus: 'clean',
    policy: 'default',
    expected: {
      outcome: 'non_blocking',
      blocking: false,
      blockingFindingIds: [],
      state: 'approved',
      checkConclusion: 'success',
      reviewEvent: 'APPROVE',
      requiresHuman: false,
    },
  },
  {
    corpus: 'clean',
    policy: 'strict_medium',
    expected: {
      outcome: 'non_blocking',
      blocking: false,
      blockingFindingIds: [],
      state: 'approved',
      checkConclusion: 'success',
      reviewEvent: 'APPROVE',
      requiresHuman: false,
    },
  },
  // Mixed severities and evidence levels: only the policy changes which finding blocks.
  {
    corpus: 'mixed_severity_and_evidence',
    policy: 'default',
    expected: {
      outcome: 'non_blocking',
      blocking: false,
      blockingFindingIds: [],
      state: 'approved_with_notes',
      checkConclusion: 'success',
      reviewEvent: 'COMMENT',
      requiresHuman: false,
    },
  },
  {
    corpus: 'mixed_severity_and_evidence',
    policy: 'strict_medium',
    expected: {
      outcome: 'blocking',
      blocking: true,
      blockingFindingIds: ['f-medium-static'],
      state: 'changes_requested',
      checkConclusion: 'failure',
      reviewEvent: 'REQUEST_CHANGES',
      requiresHuman: false,
    },
  },
  {
    corpus: 'mixed_severity_and_evidence',
    policy: 'reproduced_only',
    expected: {
      outcome: 'non_blocking',
      blocking: false,
      blockingFindingIds: [],
      state: 'approved_with_notes',
      checkConclusion: 'success',
      reviewEvent: 'COMMENT',
      requiresHuman: false,
    },
  },
  {
    corpus: 'mixed_severity_and_evidence',
    policy: 'runtime_floor',
    expected: {
      outcome: 'blocking',
      blocking: true,
      blockingFindingIds: ['f-low-runtime'],
      state: 'changes_requested',
      checkConclusion: 'failure',
      reviewEvent: 'REQUEST_CHANGES',
      requiresHuman: false,
    },
  },
  // Requesting model_inferred floor still clamps to static_tool.
  {
    corpus: 'mixed_severity_and_evidence',
    policy: 'model_inferred_requested',
    expected: {
      outcome: 'non_blocking',
      blocking: false,
      blockingFindingIds: [],
      state: 'approved_with_notes',
      checkConclusion: 'success',
      reviewEvent: 'COMMENT',
      requiresHuman: false,
    },
  },
  // Same findings, only policy flips the outcome between blocking and non-blocking.
  {
    corpus: 'policy_flip_only',
    policy: 'default',
    expected: {
      outcome: 'blocking',
      blocking: true,
      blockingFindingIds: ['f-high-static'],
      state: 'changes_requested',
      checkConclusion: 'failure',
      reviewEvent: 'REQUEST_CHANGES',
      requiresHuman: false,
    },
  },
  {
    corpus: 'policy_flip_only',
    policy: 'reproduced_only',
    expected: {
      outcome: 'non_blocking',
      blocking: false,
      blockingFindingIds: [],
      state: 'approved_with_notes',
      checkConclusion: 'success',
      reviewEvent: 'COMMENT',
      requiresHuman: false,
    },
  },
  {
    corpus: 'policy_flip_only',
    policy: 'model_inferred_requested',
    expected: {
      outcome: 'blocking',
      blocking: true,
      blockingFindingIds: ['f-high-static'],
      state: 'changes_requested',
      checkConclusion: 'failure',
      reviewEvent: 'REQUEST_CHANGES',
      requiresHuman: false,
    },
  },
  // Unresolved mandatory tool with only advisory evidence stays incomplete.
  {
    corpus: 'unresolved_mandatory_tool_advisory',
    policy: 'default',
    expected: {
      outcome: 'incomplete',
      blocking: true,
      blockingFindingIds: [],
      state: 'incomplete',
      checkConclusion: 'action_required',
      reviewEvent: 'COMMENT',
      requiresHuman: true,
    },
  },
  {
    corpus: 'unresolved_mandatory_tool_advisory',
    policy: 'strict_medium',
    expected: {
      outcome: 'incomplete',
      blocking: true,
      blockingFindingIds: [],
      state: 'incomplete',
      checkConclusion: 'action_required',
      reviewEvent: 'COMMENT',
      requiresHuman: true,
    },
  },
  // Requesting fail_open cannot pass an unresolved mandatory tool.
  {
    corpus: 'unresolved_mandatory_tool_advisory',
    policy: 'default',
    failureMode: 'fail_open',
    mandatoryAgentAffected: true,
    expected: {
      outcome: 'incomplete',
      blocking: true,
      blockingFindingIds: [],
      state: 'incomplete',
      checkConclusion: 'action_required',
      reviewEvent: 'COMMENT',
      requiresHuman: true,
    },
  },
  // Unresolved mandatory tool combined with a finding that flips under strict_medium:
  // blocking takes precedence over incomplete when policy makes the finding blocking.
  {
    corpus: 'unresolved_mandatory_tool_with_policy_flip',
    policy: 'default',
    expected: {
      outcome: 'incomplete',
      blocking: true,
      blockingFindingIds: [],
      state: 'incomplete',
      checkConclusion: 'action_required',
      reviewEvent: 'COMMENT',
      requiresHuman: true,
    },
  },
  {
    corpus: 'unresolved_mandatory_tool_with_policy_flip',
    policy: 'strict_medium',
    expected: {
      outcome: 'blocking',
      blocking: true,
      blockingFindingIds: ['f-medium-static-flip'],
      state: 'changes_requested',
      checkConclusion: 'failure',
      reviewEvent: 'REQUEST_CHANGES',
      requiresHuman: false,
    },
  },
];

interface ReviewPayload {
  agent: string;
  manifestVersion: string;
  head: string;
  findings: Finding[];
  mandatoryTools: MandatoryToolInput[];
}

function mockReview(reviewInput: typeof input, fixture: CorpusFixture): ReviewPayload {
  if (reviewInput.head !== head) throw new Error('Unexpected head');
  return {
    agent: 'm1-mock-specialist',
    manifestVersion: '1.0.0',
    head: reviewInput.head,
    findings: fixture.findings.map((item) => ({ ...item })),
    mandatoryTools: fixture.mandatoryTools.map((tool) => ({ ...tool })),
  };
}

function conclude(
  payload: Pick<ReviewPayload, 'findings' | 'mandatoryTools'>,
  policy: BlockingPolicy,
  failureMode: ReviewFailureMode = 'fail_closed',
  mandatoryAgentAffected = true,
) {
  const decision = computeAgentDecision({
    findings: payload.findings,
    mandatoryTools: payload.mandatoryTools,
    policy,
  });
  const state: WorkflowState =
    decision.outcome === 'blocking'
      ? 'changes_requested'
      : decision.outcome === 'incomplete'
        ? 'incomplete'
        : payload.findings.length > 0
          ? 'approved_with_notes'
          : 'approved';
  const blockingFindingPresent = decision.findingEvaluations.some((entry) => entry.blocking);
  const check = mapWorkflowStateToCheck({
    state,
    failureMode,
    mandatoryAgentAffected,
    blockingFindingPresent,
  });
  return { decision, state, check };
}

const copyOutput = (value: unknown) => deserialize(serialize(value));

const findingIdentities = (findings: readonly Finding[]) =>
  findings.map(({ id, fingerprint, agentId, headSha, severity, evidenceLevel, confidence }) => ({
    id,
    fingerprint,
    agentId,
    headSha,
    severity,
    evidenceLevel,
    confidence,
  }));

async function runMatrixEntry(entry: MatrixEntry) {
  const fixture = CORPUS[entry.corpus];
  if (!fixture) throw new Error(`Unknown corpus fixture: ${entry.corpus}`);
  const policy = POLICIES[entry.policy];
  const failureMode = entry.failureMode ?? 'fail_closed';
  const mandatoryAgentAffected = entry.mandatoryAgentAffected ?? true;

  const directReview = mockReview(input, fixture);
  const direct = {
    ...directReview,
    ...conclude(directReview, policy, failureMode, mandatoryAgentAffected),
  };

  const review = vi.fn(
    ({
      head: actualHead,
      dependencies,
    }: {
      head: string;
      dependencies: Readonly<Record<string, unknown>>;
    }) => {
      expect(dependencies).toEqual({ start: { type: 'pull_request', admitted: true } });
      return mockReview({ ...input, head: actualHead }, fixture);
    },
  );
  const handlers = createScannerSpecialistHandlers({
    head,
    inventory: {
      scanners: [],
      agents: [{ key: 'm1-mock-specialist', manifestVersion: '1.0.0' }],
    },
    scan: vi.fn(),
    review,
  });
  const records: Array<{ nodeId: string; status: 'succeeded' | 'failed' }> = [];
  const outputs: Record<string, unknown> = {};
  const dispatch = (nodeId: string) =>
    dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: { key: document.key, version: document.version, contentDigest: digest, records },
      nodeId,
      event: { type: 'pull_request', admitted: true },
      outputs,
      copyOutput,
      handlers: {
        ...handlers,
        finish: ({ dependencies }) => dependencies.review,
      },
    });

  for (const nodeId of ['start', 'review', 'finish']) {
    const result = await dispatch(nodeId);
    expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
      throw new Error(`node ${nodeId} failed`);
    }
    records.push(result.record);
    outputs[nodeId] = result.output;
  }

  const dispatchedReview = outputs.review as ReviewPayload;
  const dispatched = {
    ...dispatchedReview,
    ...conclude(dispatchedReview, policy, failureMode, mandatoryAgentAffected),
  };

  expect(dispatched).toEqual(direct);
  expect(dispatched.head).toBe(head);
  expect(findingIdentities(dispatched.findings)).toEqual(findingIdentities(fixture.findings));
  expect(findingIdentities(dispatched.findings)).toEqual(findingIdentities(direct.findings));
  expect(outputs.finish).toEqual(outputs.review);
  expect(await dispatch('review')).toEqual({ kind: 'already_completed', nodeId: 'review' });
  expect(review).toHaveBeenCalledOnce();

  expect(dispatched.decision.outcome).toBe(entry.expected.outcome);
  expect(dispatched.decision.blocking).toBe(entry.expected.blocking);
  expect(
    dispatched.decision.findingEvaluations
      .filter((item) => item.blocking)
      .map((item) => item.findingId),
  ).toEqual(entry.expected.blockingFindingIds);
  expect(dispatched.state).toBe(entry.expected.state);
  expect(dispatched.check.checkConclusion).toBe(entry.expected.checkConclusion);
  expect(dispatched.check.reviewEvent).toBe(entry.expected.reviewEvent);
  expect(dispatched.check.requiresHuman).toBe(entry.expected.requiresHuman);

  return dispatched;
}

describe('offline dispatch and policy corpus parity', () => {
  it.each(
    MATRIX.map((entry, index) => ({
      ...entry,
      label: `${index + 1}:${entry.corpus}:${entry.policy}:${entry.failureMode ?? 'fail_closed'}`,
    })),
  )('matches direct and independent expectations for $label', async (entry) => {
    const result = await runMatrixEntry(entry);
    if (entry.failureMode === 'fail_open' && entry.mandatoryAgentAffected === true) {
      expect(result.check.requestedFailureMode).toBe('fail_open');
      expect(result.check.effectiveFailureMode).toBe('fail_closed');
    }
  });

  it('produces identical outcomes without policy leakage across interleaved runs', async () => {
    const baselineFindings = deserialize(serialize(CORPUS));
    const baselinePolicies = deserialize(serialize(POLICIES));

    const interleavedOrder = [
      MATRIX[3], // mixed / strict_medium -> blocking
      MATRIX[8], // policy_flip_only / reproduced_only -> non_blocking
      MATRIX[10], // unresolved mandatory advisory / default -> incomplete
      MATRIX[7], // policy_flip_only / default -> blocking
      MATRIX[2], // mixed / default -> non_blocking
      MATRIX[14], // unresolved mandatory + flip / strict_medium -> blocking
      MATRIX[13], // unresolved mandatory + flip / default -> incomplete
      MATRIX[5], // mixed / runtime_floor -> blocking
      MATRIX[6], // mixed / model_inferred_requested -> non_blocking
      MATRIX[0], // clean / default -> non_blocking
      MATRIX[3], // repeat mixed / strict_medium -> blocking
      MATRIX[8], // repeat policy_flip_only / reproduced_only -> non_blocking
    ];

    for (const entry of interleavedOrder) {
      if (!entry) throw new Error('Missing interleaved matrix entry');
      await runMatrixEntry(entry);
    }

    expect(CORPUS).toEqual(baselineFindings);
    expect(POLICIES).toEqual(baselinePolicies);
  });

  it('does not grant parity when specialist execution fails', async () => {
    const review = vi.fn().mockRejectedValue(new Error('synthetic specialist failure'));
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [],
        agents: [{ key: 'm1-mock-specialist', manifestVersion: '1.0.0' }],
      },
      scan: vi.fn(),
      review,
    });
    const result = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: {
        key: document.key,
        version: document.version,
        contentDigest: digest,
        records: [{ nodeId: 'start', status: 'succeeded' }],
      },
      nodeId: 'review',
      event: { type: 'pull_request', admitted: true },
      outputs: { start: { type: 'pull_request', admitted: true } },
      copyOutput,
      handlers,
    });
    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'review', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(review).toHaveBeenCalledOnce();
    expect(result).not.toEqual(expect.objectContaining({ output: expect.anything() }));
  });
});
