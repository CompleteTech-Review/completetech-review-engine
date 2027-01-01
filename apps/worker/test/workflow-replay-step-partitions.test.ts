import { deserialize, serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';
import {
  computeAgentDecision,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
  type WorkflowStateDecision,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import type { PinnedNodeCompletionSnapshot } from '../src/resume-pinned-node.js';
import type { WorkflowFinishInput } from '../src/workflow-node-dispatch.js';
import {
  runWorkflowSerialReplay,
  type WorkflowSerialReplayResult,
  type WorkflowSerialReplayStore,
} from '../src/workflow-serial-replay.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const versionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'run-step-partitions-1';
const digestV1 = '1'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };

const copy = (value: unknown): unknown => deserialize(serialize(value));

const joiningDocument = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'fixture-join-partitions',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'route',
      type: 'routing',
      dependsOn: ['start'],
      config: { preset: 'fixture-join-partitions' },
    },
    {
      id: 'branch-alpha',
      type: 'specialist_agent',
      dependsOn: ['route'],
      config: {
        agent: 'agent-alpha',
        manifestVersion: '1.0.0',
        timeoutMs: 30000,
        maxCostMicrousd: 100000,
      },
    },
    {
      id: 'branch-beta',
      type: 'specialist_agent',
      dependsOn: ['route'],
      config: {
        agent: 'agent-beta',
        manifestVersion: '1.0.0',
        timeoutMs: 30000,
        maxCostMicrousd: 100000,
      },
    },
    {
      id: 'join',
      type: 'context_transform',
      dependsOn: ['branch-alpha', 'branch-beta'],
      config: { transform: 'truncate', maxCharacters: 4000 },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: ['branch-alpha', 'branch-beta', 'join'],
      config: {},
    },
  ],
});

const joiningSelection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: joiningDocument.key,
  expectedDigest: digestV1,
};

const approvedDecision = computeAgentDecision({ findings: [] });

const joiningFinishInput: WorkflowFinishInput = {
  requiredSpecialists: ['agent-alpha', 'agent-beta'],
  decision: approvedDecision,
  specialistOutputs: [
    { nodeId: 'branch-alpha', agentId: 'agent-alpha', required: true },
    { nodeId: 'branch-beta', agentId: 'agent-beta', required: true },
  ],
};

const failingBranchDocument = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'fixture-failing-branch-partitions',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'route',
      type: 'routing',
      dependsOn: ['start'],
      config: { preset: 'fixture-failing-branch-partitions' },
    },
    {
      id: 'branch-a-fail',
      type: 'specialist_agent',
      dependsOn: ['route'],
      config: {
        agent: 'agent-a',
        manifestVersion: '1.0.0',
        timeoutMs: 30000,
        maxCostMicrousd: 100000,
      },
    },
    {
      id: 'branch-b-ok',
      type: 'specialist_agent',
      dependsOn: ['route'],
      config: {
        agent: 'agent-b',
        manifestVersion: '1.0.0',
        timeoutMs: 30000,
        maxCostMicrousd: 100000,
      },
    },
    {
      id: 'blocked-after-a',
      type: 'context_transform',
      dependsOn: ['branch-a-fail'],
      config: { transform: 'truncate', maxCharacters: 4000 },
    },
    {
      id: 'sibling-after-b',
      type: 'context_transform',
      dependsOn: ['branch-b-ok'],
      config: { transform: 'truncate', maxCharacters: 4000 },
    },
    {
      id: 'join-finish',
      type: 'finish',
      dependsOn: ['blocked-after-a', 'sibling-after-b'],
      config: {},
    },
  ],
});

const failingBranchSelection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: failingBranchDocument.key,
  expectedDigest: digestV1,
};

function makeEmptySnapshot(
  document: WorkflowDocument,
  contentDigest: string,
): PinnedNodeCompletionSnapshot {
  return {
    ledger: {
      tenantId,
      runId,
      versionId,
      ledger: {
        key: document.key,
        version: document.version,
        contentDigest,
        records: [],
      },
    },
    outputs: {
      tenantId,
      runId,
      versionId,
      values: {},
    },
  };
}

/** In-memory checkpoint port that stores only detached deep copies of committed state. */
function makeCheckpointPort(seed: PinnedNodeCompletionSnapshot) {
  let stored = copy(seed) as PinnedNodeCompletionSnapshot;
  let commits = 0;

  const store: WorkflowSerialReplayStore = {
    async readSnapshot() {
      return copy(stored) as PinnedNodeCompletionSnapshot;
    },
    async compareAndCommit(request) {
      commits += 1;
      if (JSON.stringify(request.expectedLedger) !== JSON.stringify(stored.ledger.ledger)) {
        return 'conflict';
      }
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
      return 'committed';
    },
  };

  return {
    store,
    getCommits: () => commits,
    exportSnapshot: () => copy(stored) as PinnedNodeCompletionSnapshot,
  };
}

function recordCall(counts: Record<string, number>, nodeId: string): void {
  counts[nodeId] = (counts[nodeId] ?? 0) + 1;
}

function normalizeSummary(
  result: WorkflowSerialReplayResult,
  finishNodeId: string,
  handlerCalls: Record<string, number>,
) {
  const sortedRecords = [...result.snapshot.ledger.ledger.records].sort((left, right) =>
    left.nodeId.localeCompare(right.nodeId),
  );
  const finishOutput = Object.hasOwn(result.snapshot.outputs.values, finishNodeId)
    ? (result.snapshot.outputs.values[finishNodeId] as WorkflowStateDecision)
    : null;
  const sortedCalls = Object.fromEntries(
    Object.entries(handlerCalls).sort(([left], [right]) => left.localeCompare(right)),
  );
  return {
    reason: result.reason,
    ledgerRecords: sortedRecords,
    outputs: result.snapshot.outputs.values,
    blocked: [...result.replay.prevented].sort(),
    finishEvidence: finishOutput,
    handlerCalls: sortedCalls,
  };
}

function assertPausedPrefixIsIncomplete(
  leg: WorkflowSerialReplayResult,
  finishNodeId: string,
): void {
  expect(leg.reason).not.toBe('complete');
  expect(leg.replay.ready.length + leg.replay.waiting.length).toBeGreaterThan(0);
  expect(Object.hasOwn(leg.snapshot.outputs.values, finishNodeId)).toBe(false);
}

interface PartitionStep {
  maxSteps?: number;
  omitSpecialist?: boolean;
  omitTransform?: boolean;
}

async function runJoiningPartitioned(steps: readonly PartitionStep[]) {
  const handlerCalls: Record<string, number> = {};
  let carriedSnapshot = makeEmptySnapshot(joiningDocument, digestV1);
  let lastResult: WorkflowSerialReplayResult | undefined;
  let totalCommits = 0;

  for (const [index, step] of steps.entries()) {
    const port = makeCheckpointPort(carriedSnapshot);
    const result = await runWorkflowSerialReplay({
      selection: joiningSelection,
      runId,
      document: joiningDocument,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: port.store,
      ...(step.maxSteps !== undefined ? { maxSteps: step.maxSteps } : {}),
      router: ({ preset }) => {
        recordCall(handlerCalls, 'route');
        return { route: preset };
      },
      handlers: {
        ...(step.omitSpecialist
          ? {}
          : {
              specialist_agent: ({ node }) => {
                recordCall(handlerCalls, node.id);
                return { agentId: node.config.agent, status: 'completed' };
              },
            }),
        ...(step.omitTransform
          ? {}
          : {
              context_transform: ({ node, dependencies }) => {
                recordCall(handlerCalls, node.id);
                return {
                  joined: Object.keys(dependencies).sort(),
                };
              },
            }),
      },
      finish: joiningFinishInput,
    });

    totalCommits += port.getCommits();
    // Reconstruct the next caller strictly from detached copied ledger and outputs.
    carriedSnapshot = port.exportSnapshot();
    lastResult = result;

    if (index < steps.length - 1) {
      assertPausedPrefixIsIncomplete(result, 'finish');
    }
  }

  return {
    result: lastResult!,
    handlerCalls,
    totalCommits,
    summary: normalizeSummary(lastResult!, 'finish', handlerCalls),
  };
}

async function runFailingBranchPartitioned(steps: readonly PartitionStep[]) {
  const handlerCalls: Record<string, number> = {};
  let carriedSnapshot = makeEmptySnapshot(failingBranchDocument, digestV1);
  let lastResult: WorkflowSerialReplayResult | undefined;
  let totalCommits = 0;

  for (const [index, step] of steps.entries()) {
    const port = makeCheckpointPort(carriedSnapshot);
    const result = await runWorkflowSerialReplay({
      selection: failingBranchSelection,
      runId,
      document: failingBranchDocument,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: port.store,
      ...(step.maxSteps !== undefined ? { maxSteps: step.maxSteps } : {}),
      router: ({ preset }) => {
        recordCall(handlerCalls, 'route');
        return { route: preset };
      },
      handlers: {
        ...(step.omitSpecialist
          ? {}
          : {
              specialist_agent: ({ node }) => {
                recordCall(handlerCalls, node.id);
                if (node.config.agent === 'agent-a') {
                  throw new Error('deterministic branch-a failure');
                }
                return { agentId: node.config.agent, status: 'completed' };
              },
            }),
        ...(step.omitTransform
          ? {}
          : {
              context_transform: ({ node, dependencies }) => {
                recordCall(handlerCalls, node.id);
                return {
                  transformed: Object.keys(dependencies).sort(),
                };
              },
            }),
      },
    });

    totalCommits += port.getCommits();
    carriedSnapshot = port.exportSnapshot();
    lastResult = result;

    if (index < steps.length - 1) {
      assertPausedPrefixIsIncomplete(result, 'join-finish');
    }
  }

  return {
    result: lastResult!,
    handlerCalls,
    totalCommits,
    summary: normalizeSummary(lastResult!, 'join-finish', handlerCalls),
  };
}

describe('workflow serial replay step partitions', () => {
  it('produces identical completion decisions, outputs, finish evidence and call counts across maxSteps partitions', async () => {
    const baseline = await runJoiningPartitioned([{}]);

    expect(baseline.result.reason).toBe('complete');
    expect(baseline.totalCommits).toBe(6);
    expect(baseline.summary.blocked).toEqual([]);
    expect(baseline.summary.finishEvidence?.state).toBe('approved');
    expect(baseline.summary.finishEvidence?.blocking).toBe(false);
    expect(baseline.summary.handlerCalls).toEqual({
      'branch-alpha': 1,
      'branch-beta': 1,
      join: 1,
      route: 1,
    });

    const partitions: PartitionStep[][] = [
      [
        { maxSteps: 1 },
        { maxSteps: 1 },
        { maxSteps: 1 },
        { maxSteps: 1 },
        { maxSteps: 1 },
        { maxSteps: 1 },
      ],
      [{ maxSteps: 2 }, { maxSteps: 2 }, { maxSteps: 2 }],
      [{ maxSteps: 3 }, { maxSteps: 3 }],
      [{ maxSteps: 0 }, { maxSteps: 2 }, { maxSteps: 1 }, { maxSteps: 3 }],
      [{ maxSteps: 5 }, { maxSteps: 1 }],
    ];

    for (const partition of partitions) {
      const partitioned = await runJoiningPartitioned(partition);
      expect(partitioned.summary).toEqual(baseline.summary);
      expect(partitioned.totalCommits).toBe(6);
    }
  });

  it('pauses on a temporarily unavailable handler without marking complete or re-running committed work', async () => {
    const baseline = await runJoiningPartitioned([{}]);

    // Pause first when specialist_agent is unavailable, then again when join's transform is unavailable.
    const withUnavailable = await runJoiningPartitioned([
      { maxSteps: 4, omitSpecialist: true },
      { maxSteps: 3, omitTransform: true },
      { maxSteps: 2 },
    ]);

    expect(withUnavailable.summary).toEqual(baseline.summary);
    expect(withUnavailable.totalCommits).toBe(6);
  });

  it('preserves failure isolation, independent sibling completion, blocked descendants and call counts across partitions', async () => {
    const baseline = await runFailingBranchPartitioned([{}]);

    expect(baseline.result.reason).toBe('complete');
    expect(baseline.totalCommits).toBe(5);
    expect(baseline.summary.blocked).toEqual(['blocked-after-a', 'join-finish']);
    expect(baseline.summary.finishEvidence).toBeNull();
    expect(Object.hasOwn(baseline.summary.outputs, 'branch-a-fail')).toBe(false);
    expect(Object.hasOwn(baseline.summary.outputs, 'blocked-after-a')).toBe(false);
    expect(Object.hasOwn(baseline.summary.outputs, 'join-finish')).toBe(false);
    expect(baseline.summary.outputs['sibling-after-b']).toEqual({
      transformed: ['branch-b-ok'],
    });
    expect(baseline.summary.handlerCalls).toEqual({
      'branch-a-fail': 1,
      'branch-b-ok': 1,
      route: 1,
      'sibling-after-b': 1,
    });

    const partitions: PartitionStep[][] = [
      [{ maxSteps: 1 }, { maxSteps: 1 }, { maxSteps: 1 }, { maxSteps: 1 }, { maxSteps: 1 }],
      [{ maxSteps: 2 }, { maxSteps: 1 }, { maxSteps: 2 }],
      [{ maxSteps: 0 }, { maxSteps: 3 }, { maxSteps: 2 }],
      [{ maxSteps: 4 }, { maxSteps: 1 }],
      // Specialist branch-b completes, then sibling-after-b pauses while context_transform is unavailable.
      [{ maxSteps: 3 }, { maxSteps: 2, omitTransform: true }, { maxSteps: 1 }],
    ];

    for (const partition of partitions) {
      const partitioned = await runFailingBranchPartitioned(partition);
      expect(partitioned.summary).toEqual(baseline.summary);
      expect(partitioned.totalCommits).toBe(5);
    }
  });
});
