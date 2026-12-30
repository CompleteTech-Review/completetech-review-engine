import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  deriveWorkflowState,
  evaluateSpendGate,
  mapWorkflowStateToCheck,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { createBudgetNodeHandler } from '../src/budget-node-handler.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'budget-node-handler',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'review',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: 'reviewer', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'budget',
      type: 'budget',
      dependsOn: ['review'],
      config: { maxCostMicrousd: 10, exhaustion: 'stop_optional' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['budget'], config: {} },
  ],
});
const digest = 'a'.repeat(64);
const records: WorkflowCompletionLedger['records'] = [
  { nodeId: 'start', status: 'succeeded' },
  { nodeId: 'review', status: 'succeeded' },
];
const finding = {
  id: 'kept',
  fingerprint: 'fingerprint-kept',
  agentId: 'reviewer',
  title: 'Completed work',
  body: 'Evidence from the completed stage.',
  severity: 'low',
  evidenceLevel: 'static_tool',
  confidence: 1,
  file: 'src/example.ts',
  status: 'open',
  headSha: 'b'.repeat(40),
};
const headroom = {
  status: 'reserved' as const,
  reservationRemainingMicros: 10,
  runRemainingMicros: 10,
  dailyRemainingMicros: null,
  monthlyRemainingMicros: null,
};
const roster = [
  { id: 'review', required: true },
  { id: 'required-next', required: true },
  { id: 'optional-next', required: false },
];
const decision = (cost: number) => ({
  runId: 'run-1',
  nodeId: 'budget',
  maxCostMicrousd: 10,
  gate: evaluateSpendGate(headroom, cost),
});
const input = (outputs: Record<string, unknown>, extra: object = {}) =>
  dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger: {
      key: document.key,
      version: document.version,
      contentDigest: digest,
      records,
    },
    nodeId: 'budget',
    event: { type: 'pull_request', admitted: true },
    outputs,
    copyOutput: (value) => structuredClone(value),
    ...extra,
  });

describe('budget node handler', () => {
  it('dispatches an allowed decision with completed findings and pending stage roster', async () => {
    const handler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: decision(10),
      pendingRoster: roster,
    });
    const result = await input(
      { review: { findings: [finding] } },
      { handlers: { budget: handler } },
    );
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: {
        outcome: 'continue',
        completeness: 'incomplete',
        findings: [finding],
        stages: [
          { id: 'review', required: true, status: 'completed' },
          { id: 'required-next', required: true, status: 'waiting' },
          { id: 'optional-next', required: false, status: 'waiting' },
        ],
      },
    });
  });

  it('dispatches exhausted optional work and the existing policy cannot approve it', async () => {
    const handler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: decision(11),
      pendingRoster: roster,
    });
    const result = await input(
      { review: { findings: [finding] } },
      { handlers: { budget: handler } },
    );
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: {
        outcome: 'budget_stopped',
        completeness: 'incomplete',
        findings: [finding],
        stages: [
          { id: 'review', status: 'completed' },
          { id: 'required-next', required: true, status: 'waiting' },
          { id: 'optional-next', required: false, status: 'stopped_budget' },
        ],
      },
    });
    if (result.kind !== 'executed' || result.outcome !== 'succeeded') throw new Error('no result');
    const stopped = result.output as {
      findings: (typeof finding)[];
      budget: { exhausted: boolean; reasons: string[] };
      stages: { id: string; required: boolean; status: string }[];
    };
    const agentDecision = computeAgentDecision({
      findings: stopped.findings,
      budget: stopped.budget,
    });
    const state = deriveWorkflowState({
      decision: agentDecision,
      requiredSpecialists: ['review', 'required-next'],
      specialists: stopped.stages.map((stage) => ({
        agentId: stage.id,
        required: stage.required,
        status: stage.status === 'completed' ? ('completed' as const) : ('missing' as const),
      })),
    });
    const check = mapWorkflowStateToCheck({
      state: state.state,
      failureMode: 'fail_open',
      mandatoryAgentAffected: false,
    });
    expect(state.state).not.toBe('approved');
    expect(check.reviewEvent).not.toBe('APPROVE');
  });

  it('rejects a trusted decision bound to the wrong declared ceiling', async () => {
    const handler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: { ...decision(10), maxCostMicrousd: 9 },
      pendingRoster: roster,
    });
    expect(
      await input({ review: { findings: [finding] } }, { handlers: { budget: handler } }),
    ).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { status: 'failed' },
    });
  });

  it('rejects duplicate roster stages and malformed completed evidence', async () => {
    for (const [pendingRoster, output] of [
      [[...roster, { id: 'review', required: false }], { findings: [finding] }],
      [roster, { findings: [{ ...finding, severity: 'unknown' }] }],
    ] as const) {
      const handler = createBudgetNodeHandler({
        runId: 'run-1',
        nodeId: 'budget',
        decision: decision(11),
        pendingRoster,
      });
      expect(await input({ review: output }, { handlers: { budget: handler } })).toMatchObject({
        kind: 'executed',
        outcome: 'handler_failed',
      });
    }
  });

  it('does not invoke the handler again when dispatch replays a completed budget record', async () => {
    const handler = vi.fn(
      createBudgetNodeHandler({
        runId: 'run-1',
        nodeId: 'budget',
        decision: decision(11),
        pendingRoster: roster,
      }),
    );
    const result = await input(
      { review: { findings: [finding] } },
      {
        ledger: {
          key: document.key,
          version: document.version,
          contentDigest: digest,
          records: [...records, { nodeId: 'budget', status: 'succeeded' }],
        },
        handlers: { budget: handler },
      },
    );
    expect(result).toEqual({ kind: 'already_completed', nodeId: 'budget' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('leaves stop_run unsupported', async () => {
    const stopRunDocument = WorkflowDocumentSchema.parse({
      ...document,
      nodes: document.nodes.map((node) =>
        node.id === 'budget' && node.type === 'budget'
          ? { ...node, config: { ...node.config, exhaustion: 'stop_run' as const } }
          : node,
      ),
    });
    const handler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: decision(11),
      pendingRoster: roster,
    });
    const unsupported = await dispatchWorkflowNode({
      document: stopRunDocument,
      contentDigest: digest,
      ledger: {
        key: stopRunDocument.key,
        version: stopRunDocument.version,
        contentDigest: digest,
        records,
      },
      nodeId: 'budget',
      event: { type: 'pull_request', admitted: true },
      outputs: { review: { findings: [finding] } },
      copyOutput: (value) => structuredClone(value),
      handlers: { budget: handler },
    });
    expect(unsupported).toMatchObject({ kind: 'executed', outcome: 'handler_failed' });
  });
});
