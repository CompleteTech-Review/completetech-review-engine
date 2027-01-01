import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowDocumentSchema,
  computeAgentDecision,
  deriveWorkflowState,
  evaluateSpendGate,
  mapWorkflowStateToCheck,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import type { PinnedNodeCompletionSnapshot } from '../src/resume-pinned-node.js';
import type { WorkflowCompletionCommitRequest } from '../src/workflow-completion-commit.js';
import { createBudgetNodeHandler } from '../src/budget-node-handler.js';
import {
  runWorkflowSerialReplay,
  type WorkflowSerialReplayStore,
} from '../src/workflow-serial-replay.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const versionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'budget-recovery-run';
const digest = '1'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
const copy = (value: unknown): unknown => deserialize(serialize(value));

const finding = {
  id: 'finding-budget-recovery',
  fingerprint: 'fingerprint-budget-recovery',
  agentId: 'reviewer',
  title: 'Completed review evidence',
  body: 'This finding was committed before the budget gate stopped optional work.',
  severity: 'low',
  evidenceLevel: 'static_tool',
  confidence: 1,
  file: 'src/example.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
} as const;

function makeDocument(includeRequired: boolean): WorkflowDocument {
  const nodes = [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'completed-review',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: {
        agent: 'reviewer',
        manifestVersion: '1.0.0',
        timeoutMs: 30000,
        maxCostMicrousd: 100000,
      },
    },
    {
      id: 'budget-stop',
      type: 'budget',
      dependsOn: ['completed-review'],
      config: { maxCostMicrousd: 10, exhaustion: 'stop_optional' },
    },
    ...(includeRequired
      ? [
          {
            id: 'required-next',
            type: 'context_transform',
            dependsOn: ['budget-stop'],
            config: { transform: 'truncate', maxCharacters: 1000 },
          },
        ]
      : []),
    {
      id: 'optional-next',
      type: 'context_transform',
      dependsOn: ['budget-stop'],
      config: { transform: 'truncate', maxCharacters: 1000 },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: includeRequired ? ['required-next', 'optional-next'] : ['optional-next'],
      config: {},
    },
  ];
  return WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: 'budget-stop-recovery',
    version: 1,
    nodes,
  });
}

function makeStore(document: WorkflowDocument, acknowledgementUnknownAtCommit = 0) {
  const initialLedger: WorkflowCompletionLedger = {
    key: document.key,
    version: document.version,
    contentDigest: digest,
    records: [],
  };
  let stored: PinnedNodeCompletionSnapshot = {
    ledger: { tenantId, runId, versionId, ledger: initialLedger },
    outputs: { tenantId, runId, versionId, values: {} },
  };
  let reads = 0;
  let commits = 0;
  const requests: WorkflowCompletionCommitRequest[] = [];
  const store: WorkflowSerialReplayStore = {
    async readSnapshot() {
      reads += 1;
      return copy(stored) as PinnedNodeCompletionSnapshot;
    },
    async compareAndCommit(request) {
      commits += 1;
      requests.push(request);
      stored = {
        ledger: {
          tenantId: request.tenantId,
          runId: request.runId,
          versionId: request.versionId,
          ledger: copy(request.ledger) as WorkflowCompletionLedger,
        },
        outputs: {
          tenantId: request.tenantId,
          runId: request.runId,
          versionId: request.versionId,
          values: copy(request.outputs) as Record<string, unknown>,
        },
      };
      return commits === acknowledgementUnknownAtCommit ? 'acknowledgement_unknown' : 'committed';
    },
  };
  return {
    store,
    getStored: () => copy(stored) as PinnedNodeCompletionSnapshot,
    getReads: () => reads,
    getCommits: () => commits,
    requests,
  };
}

const selectionFor = (document: WorkflowDocument): PinnedWorkflowSelection => ({
  tenantId,
  versionId,
  templateKey: document.key,
  expectedDigest: digest,
});

function policy(output: unknown, requiredPending: boolean) {
  const value = output as {
    findings: (typeof finding)[];
    budget: {
      exhausted: boolean;
      reasons: (
        'reservation_exhausted' | 'run_cap' | 'daily_cap' | 'monthly_cap' | 'reservation_closed'
      )[];
    };
    stages: { id: string; required: boolean; status: 'completed' | 'waiting' | 'stopped_budget' }[];
  };
  const decision = computeAgentDecision({ findings: value.findings, budget: value.budget });
  const workflow = deriveWorkflowState({
    decision,
    specialists: value.stages.map((stage) => ({
      agentId: stage.id,
      required: stage.required,
      status:
        stage.status === 'completed'
          ? 'completed'
          : stage.status === 'waiting'
            ? 'missing'
            : 'skipped',
    })),
  });
  expect(decision.outcome).toBe('incomplete');
  expect(workflow.state).toBe('incomplete');
  const mapped = mapWorkflowStateToCheck({
    state: workflow.state,
    failureMode: 'fail_open',
    mandatoryAgentAffected: requiredPending,
  });
  expect(mapped.reviewEvent).toBe('COMMENT');
  expect(mapped.reviewEvent).not.toBe('APPROVE');
  return { decision, workflow, mapped };
}

describe('budget stop serial replay commit recovery', () => {
  it.each([
    { label: 'required work is waiting', includeRequired: true },
    { label: 'only optional work remains', includeRequired: false },
  ])(
    'reads back the committed denied gate when the acknowledgement is unknown ($label)',
    async ({ includeRequired }) => {
      const document = makeDocument(includeRequired);
      const selection = selectionFor(document);
      const gate = evaluateSpendGate(
        {
          status: 'reserved',
          reservationRemainingMicros: 10,
          runRemainingMicros: 10,
          dailyRemainingMicros: null,
          monthlyRemainingMicros: null,
        },
        11,
      );
      expect(gate.allowed).toBe(false);

      const baseline = makeStore(document);
      const baselineResult = await runWorkflowSerialReplay({
        selection,
        runId,
        document,
        contentDigest: digest,
        event,
        copyOutput: copy,
        store: baseline.store,
        handlers: {
          specialist_agent: () => ({ findings: [finding] }),
          budget: createBudgetNodeHandler({
            runId,
            nodeId: 'budget-stop',
            decision: { runId, nodeId: 'budget-stop', maxCostMicrousd: 10, gate },
            pendingRoster: [
              { id: 'completed-review', required: true },
              ...(includeRequired ? [{ id: 'required-next', required: true }] : []),
              { id: 'optional-next', required: false },
            ],
          }),
        },
        maxSteps: 3,
      });
      expect(baselineResult.reason).toBe('paused_step_limit');
      expect(baselineResult.dispatchedNodeIds).toEqual([
        'start',
        'completed-review',
        'budget-stop',
      ]);

      const recoveredStore = makeStore(document, 3);
      const firstLeg = await runWorkflowSerialReplay({
        selection,
        runId,
        document,
        contentDigest: digest,
        event,
        copyOutput: copy,
        store: recoveredStore.store,
        handlers: {
          specialist_agent: () => ({ findings: [finding] }),
          budget: createBudgetNodeHandler({
            runId,
            nodeId: 'budget-stop',
            decision: { runId, nodeId: 'budget-stop', maxCostMicrousd: 10, gate },
            pendingRoster: [
              { id: 'completed-review', required: true },
              ...(includeRequired ? [{ id: 'required-next', required: true }] : []),
              { id: 'optional-next', required: false },
            ],
          }),
        },
        maxSteps: 3,
      });
      expect(firstLeg.reason).toBe('commit_acknowledgement_unknown');
      expect(firstLeg.reconciled?.nodeId).toBe('budget-stop');
      expect(firstLeg.snapshot).toEqual(recoveredStore.getStored());

      const repeatedBudget = vi.fn(() => ({
        ...(firstLeg.snapshot.outputs.values['budget-stop'] as object),
        outcome: 'continue',
      }));
      const resumed = await runWorkflowSerialReplay({
        selection,
        runId,
        document,
        contentDigest: digest,
        event,
        copyOutput: copy,
        store: recoveredStore.store,
        handlers: {
          budget: repeatedBudget as never,
        },
      });

      expect(repeatedBudget).not.toHaveBeenCalled();
      expect(resumed.reason).toBe('paused_unavailable');
      expect(recoveredStore.getCommits()).toBe(3);
      expect(recoveredStore.getReads()).toBe(3);
      expect(resumed.snapshot.ledger).toEqual(baselineResult.snapshot.ledger);
      expect(resumed.snapshot.outputs).toEqual(baselineResult.snapshot.outputs);
      expect(resumed.replay.ready).toEqual(
        includeRequired ? ['optional-next', 'required-next'] : ['optional-next'],
      );

      const output = resumed.snapshot.outputs.values['budget-stop'] as {
        outcome: string;
        completeness: string;
        findings: (typeof finding)[];
        stages: { id: string; status: string }[];
      };
      expect(output.outcome).toBe('budget_stopped');
      expect(output.completeness).toBe(includeRequired ? 'incomplete' : 'complete');
      expect(output.findings).toEqual([finding]);
      expect(output.stages).toContainEqual({
        id: 'optional-next',
        required: false,
        status: 'stopped_budget',
      });
      expect(output.stages).toContainEqual({
        id: 'completed-review',
        required: true,
        status: 'completed',
      });
      if (includeRequired) {
        expect(output.stages).toContainEqual({
          id: 'required-next',
          required: true,
          status: 'waiting',
        });
      }
      const { decision, workflow, mapped } = policy(output, includeRequired);
      expect(decision.outcome).not.toBe('non_blocking');
      expect(workflow.state).toBe('incomplete');
      expect(mapped.reviewEvent).not.toBe('APPROVE');
    },
  );
});
