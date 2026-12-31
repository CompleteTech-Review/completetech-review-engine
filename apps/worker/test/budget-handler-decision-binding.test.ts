import { describe, expect, it } from 'vitest';
import {
  computeAgentDecision,
  deriveWorkflowState,
  evaluateSpendGate,
  mapWorkflowStateToCheck,
  WorkflowDocumentSchema,
  type SpendGateDecision,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { createBudgetNodeHandler, type BudgetPendingStage } from '../src/budget-node-handler.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'budget-handler-decision-binding',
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

const makeFinding = (id: string) => ({
  id,
  fingerprint: `fingerprint-${id}`,
  agentId: 'reviewer',
  title: `Finding ${id}`,
  body: `Evidence from ${id}.`,
  severity: 'low' as const,
  evidenceLevel: 'static_tool' as const,
  confidence: 1,
  file: 'src/example.ts',
  status: 'open' as const,
  headSha: 'b'.repeat(40),
});

const headroom = {
  status: 'reserved' as const,
  reservationRemainingMicros: 10,
  runRemainingMicros: 10,
  dailyRemainingMicros: null,
  monthlyRemainingMicros: null,
};

const dispatch = (
  outputs: Record<string, unknown>,
  handler: ReturnType<typeof createBudgetNodeHandler>,
) =>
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
    handlers: { budget: handler },
  });

describe('budget handler decision binding', () => {
  it('keeps a stopped run stopped and preserves findings and required-stage incompleteness after source mutation', async () => {
    const gate: SpendGateDecision = evaluateSpendGate(headroom, 11);
    const decision = {
      runId: 'run-1',
      nodeId: 'budget',
      maxCostMicrousd: 10,
      gate,
    };
    const pendingRoster: BudgetPendingStage[] = [
      { id: 'review', required: true },
      { id: 'required-next', required: true },
      { id: 'optional-next', required: false },
    ];
    const options = {
      runId: 'run-1',
      nodeId: 'budget',
      decision,
      pendingRoster,
    };
    const keptFinding = makeFinding('kept-after-stop');
    const handler = createBudgetNodeHandler(options);

    // Mutate every input object after creation.
    gate.allowed = true;
    gate.remainingMicros = 999;
    gate.reasons.length = 0;
    decision.runId = 'run-other';
    decision.nodeId = 'other-node';
    decision.maxCostMicrousd = 999;
    options.runId = 'run-other';
    options.nodeId = 'other-node';
    pendingRoster[0]!.required = false;
    pendingRoster[1]!.required = false;
    pendingRoster[2]!.required = true;
    pendingRoster.push({ id: 'injected', required: false });

    const result = await dispatch({ review: { findings: [keptFinding] } }, handler);
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: {
        outcome: 'budget_stopped',
        completeness: 'incomplete',
        budget: {
          exhausted: true,
          reasons: ['reservation_exhausted', 'run_cap'],
        },
        findings: [keptFinding],
        stages: [
          { id: 'review', required: true, status: 'completed' },
          { id: 'required-next', required: true, status: 'waiting' },
          { id: 'optional-next', required: false, status: 'stopped_budget' },
        ],
      },
    });

    if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
      throw new Error('Expected succeeded dispatch');
    }
    const stopped = result.output as {
      findings: (typeof keptFinding)[];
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

  it('keeps an allowed handler bound to its creation-time gate and roster when mutated to stopped', async () => {
    const gate: SpendGateDecision = evaluateSpendGate(headroom, 10);
    const pendingRoster: BudgetPendingStage[] = [
      { id: 'review', required: true },
      { id: 'optional-next', required: false },
    ];
    const handler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: {
        runId: 'run-1',
        nodeId: 'budget',
        maxCostMicrousd: 10,
        gate,
      },
      pendingRoster,
    });

    gate.allowed = false;
    gate.remainingMicros = 0;
    gate.reasons.push('run_cap');
    pendingRoster[1]!.id = 'renamed-stage';
    pendingRoster.pop();

    const finding = makeFinding('allowed-finding');
    const result = await dispatch({ review: { findings: [finding] } }, handler);
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: {
        outcome: 'continue',
        completeness: 'complete',
        budget: { exhausted: false, reasons: [] },
        findings: [finding],
        stages: [
          { id: 'review', required: true, status: 'completed' },
          { id: 'optional-next', required: false, status: 'waiting' },
        ],
      },
    });
  });

  it('enforces the creation-time limit even if the original decision limit is mutated', async () => {
    const pendingRoster: BudgetPendingStage[] = [{ id: 'review', required: true }];

    const wrongAtCreation = {
      runId: 'run-1',
      nodeId: 'budget',
      maxCostMicrousd: 9,
      gate: evaluateSpendGate(headroom, 9),
    };
    const rejectingHandler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: wrongAtCreation,
      pendingRoster,
    });
    wrongAtCreation.maxCostMicrousd = 10;

    expect(
      await dispatch({ review: { findings: [makeFinding('mismatch')] } }, rejectingHandler),
    ).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { status: 'failed' },
    });

    const rightAtCreation = {
      runId: 'run-1',
      nodeId: 'budget',
      maxCostMicrousd: 10,
      gate: evaluateSpendGate(headroom, 10),
    };
    const acceptingHandler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: rightAtCreation,
      pendingRoster,
    });
    rightAtCreation.maxCostMicrousd = 9;

    expect(
      await dispatch({ review: { findings: [makeFinding('matched')] } }, acceptingHandler),
    ).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { outcome: 'continue', completeness: 'complete' },
    });
  });

  it('keeps dependency findings isolated across repeated dispatches of the same handler', async () => {
    const handler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: {
        runId: 'run-1',
        nodeId: 'budget',
        maxCostMicrousd: 10,
        gate: evaluateSpendGate(headroom, 11),
      },
      pendingRoster: [
        { id: 'review', required: true },
        { id: 'required-next', required: true },
        { id: 'optional-next', required: false },
      ],
    });

    const firstFinding = makeFinding('dispatch-one');
    const secondFinding = makeFinding('dispatch-two');

    const first = await dispatch({ review: { findings: [firstFinding] } }, handler);
    const second = await dispatch({ review: { findings: [secondFinding] } }, handler);
    const third = await dispatch({ review: { findings: [] } }, handler);

    expect(first).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { outcome: 'budget_stopped', completeness: 'incomplete', findings: [firstFinding] },
    });
    expect(second).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { outcome: 'budget_stopped', completeness: 'incomplete', findings: [secondFinding] },
    });
    expect(third).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { outcome: 'budget_stopped', completeness: 'incomplete', findings: [] },
    });
  });

  it('preserves creation-time validation failures including sparse arrays even if repaired before dispatch', async () => {
    const sparseRoster: BudgetPendingStage[] = [];
    sparseRoster[0] = { id: 'review', required: true };
    sparseRoster[2] = { id: 'optional-next', required: false };
    const sparseRosterHandler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: {
        runId: 'run-1',
        nodeId: 'budget',
        maxCostMicrousd: 10,
        gate: evaluateSpendGate(headroom, 11),
      },
      pendingRoster: sparseRoster,
    });
    sparseRoster[1] = { id: 'required-next', required: true };
    expect(
      await dispatch({ review: { findings: [makeFinding('sparse-roster')] } }, sparseRosterHandler),
    ).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
    });

    const duplicateRoster: BudgetPendingStage[] = [
      { id: 'review', required: true },
      { id: 'review', required: false },
    ];
    const duplicateRosterHandler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: {
        runId: 'run-1',
        nodeId: 'budget',
        maxCostMicrousd: 10,
        gate: evaluateSpendGate(headroom, 11),
      },
      pendingRoster: duplicateRoster,
    });
    duplicateRoster.pop();
    expect(
      await dispatch({ review: { findings: [makeFinding('dup-roster')] } }, duplicateRosterHandler),
    ).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
    });

    const sparseReasons: string[] = [];
    sparseReasons[0] = 'run_cap';
    sparseReasons.length = 2;
    const invalidGate = {
      allowed: false,
      remainingMicros: 0,
      reasons: sparseReasons,
    };
    const invalidGateHandler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: {
        runId: 'run-1',
        nodeId: 'budget',
        maxCostMicrousd: 10,
        gate: invalidGate,
      },
      pendingRoster: [{ id: 'review', required: true }],
    });
    invalidGate.reasons = ['run_cap'];
    expect(
      await dispatch({ review: { findings: [makeFinding('sparse-gate')] } }, invalidGateHandler),
    ).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
    });

    const sparseFindings: unknown[] = [];
    sparseFindings[0] = makeFinding('sparse-dep');
    sparseFindings.length = 2;
    const validHandler = createBudgetNodeHandler({
      runId: 'run-1',
      nodeId: 'budget',
      decision: {
        runId: 'run-1',
        nodeId: 'budget',
        maxCostMicrousd: 10,
        gate: evaluateSpendGate(headroom, 10),
      },
      pendingRoster: [{ id: 'review', required: true }],
    });
    expect(await dispatch({ review: { findings: sparseFindings } }, validHandler)).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
    });
  });
});
