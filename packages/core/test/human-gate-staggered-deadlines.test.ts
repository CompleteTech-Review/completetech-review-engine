import { describe, expect, it } from 'vitest';
import { replayHumanWorkflowGate } from '../src/workflow-human-replay.js';
import { replayWorkflowGraph, type WorkflowCompletionLedger } from '../src/workflow-graph.js';
import {
  transitionHumanGate,
  type HumanGateSignal,
  type HumanGateState,
} from '../src/workflow-human-gate.js';

const document = {
  schemaVersion: 1 as const,
  key: 'staggered-human-review',
  version: 1,
  nodes: [
    {
      id: 'start',
      type: 'trigger' as const,
      dependsOn: [],
      config: { event: 'pull_request' as const },
    },
    {
      id: 'gate-a',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
    },
    {
      id: 'gate-b',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'contributor_reviewer' as const, timeoutMs: 100 },
    },
    { id: 'join', type: 'finish' as const, dependsOn: ['gate-a', 'gate-b'], config: {} },
  ],
};
const contentDigest = 'b'.repeat(64);
const initialLedger: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};

interface Branch {
  readonly nodeId: 'gate-a' | 'gate-b';
  readonly role: 'repo_admin' | 'contributor_reviewer';
  readonly runId: string;
  readonly startedAt: number;
  readonly signalAt: number;
}

function authorizedSignal(branch: Branch): HumanGateSignal {
  return {
    runId: branch.runId,
    nodeId: branch.nodeId,
    roleCheck: { role: branch.role, allowed: true },
  };
}

function jsonRoundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function replay(
  branch: Branch,
  ledger: WorkflowCompletionLedger,
  observations: { at: number; signal?: HumanGateSignal }[],
  priorState?: HumanGateState,
) {
  return replayHumanWorkflowGate({
    runId: branch.runId,
    document,
    contentDigest,
    ledger,
    nodeId: branch.nodeId,
    observations,
    ...(priorState ? { priorState } : {}),
  });
}

function runScenario(branches: readonly [Branch, Branch], order: readonly [0 | 1, 0 | 1]) {
  const checkpoints = branches.map((branch) => {
    const started = replay(branch, jsonRoundTrip(initialLedger), [{ at: branch.startedAt }]);
    return jsonRoundTrip(started.state);
  });
  const states = new Map<string, HumanGateState>();
  let ledger = jsonRoundTrip(initialLedger);

  for (const index of order) {
    const branch = branches[index];
    const result = replay(
      branch,
      jsonRoundTrip(ledger),
      [{ at: branch.signalAt, signal: authorizedSignal(branch) }],
      jsonRoundTrip(checkpoints[index]),
    );
    states.set(branch.nodeId, result.state);
    ledger = jsonRoundTrip(result.ledger);
  }

  const expectedStates = branches.map((branch) =>
    transitionHumanGate(
      {
        runId: branch.runId,
        nodeId: branch.nodeId,
        requiredRole: branch.role,
        startedAt: branch.startedAt,
        deadline: branch.startedAt + 100,
        status: 'pending',
      },
      branch.signalAt,
      authorizedSignal(branch),
    ),
  );
  const expectedRecords = [
    ...initialLedger.records,
    ...order.map((index) => ({
      nodeId: branches[index].nodeId,
      status:
        expectedStates[index]!.status === 'completed'
          ? ('succeeded' as const)
          : ('failed' as const),
    })),
  ];
  const expectedLedger = { ...initialLedger, records: expectedRecords };

  expect([...states.values()]).toEqual(order.map((index) => expectedStates[index]));
  expect(ledger).toEqual(expectedLedger);
  expect(replayWorkflowGraph(document, contentDigest, ledger)).toEqual(
    replayWorkflowGraph(document, contentDigest, expectedLedger),
  );
  return { states, ledger, graph: replayWorkflowGraph(document, contentDigest, ledger) };
}

describe('staggered human gate deadlines across a parallel join', () => {
  it('keeps branch outcomes stable across reverse processing and swapped identities', () => {
    const earlyA: Branch = {
      nodeId: 'gate-a',
      role: 'repo_admin',
      runId: 'run-a',
      startedAt: 1000,
      signalAt: 1099,
    };
    const lateB: Branch = {
      nodeId: 'gate-b',
      role: 'contributor_reviewer',
      runId: 'run-b',
      startedAt: 1020,
      signalAt: 1120,
    };
    const forward = runScenario([earlyA, lateB], [0, 1]);
    const reverse = runScenario([earlyA, lateB], [1, 0]);

    expect(forward.states).toEqual(reverse.states);
    expect(forward.graph.ready).toEqual([]);
    expect(forward.graph.prevented).toContain('join');
    expect(forward.graph.completed).not.toContain('join');

    const swappedA: Branch = {
      nodeId: 'gate-a',
      role: 'repo_admin',
      runId: 'run-a',
      startedAt: 1020,
      signalAt: 1120,
    };
    const swappedB: Branch = {
      nodeId: 'gate-b',
      role: 'contributor_reviewer',
      runId: 'run-b',
      startedAt: 1000,
      signalAt: 1099,
    };
    const swapped = runScenario([swappedA, swappedB], [1, 0]);
    expect(swapped.states.get('gate-a')?.status).toBe('incomplete');
    expect(swapped.states.get('gate-b')?.status).toBe('completed');
    expect(swapped.graph.prevented).toContain('join');
  });

  it('makes the join runnable when both authorized observations arrive before their own deadlines', () => {
    const timelyA: Branch = {
      nodeId: 'gate-a',
      role: 'repo_admin',
      runId: 'run-a',
      startedAt: 1000,
      signalAt: 1099,
    };
    const timelyB: Branch = {
      nodeId: 'gate-b',
      role: 'contributor_reviewer',
      runId: 'run-b',
      startedAt: 1020,
      signalAt: 1119,
    };
    const result = runScenario([timelyA, timelyB], [1, 0]);

    expect(result.states.get('gate-a')?.status).toBe('completed');
    expect(result.states.get('gate-b')?.status).toBe('completed');
    expect(result.graph.ready).toContain('join');
    expect(result.graph.prevented).not.toContain('join');
  });
});
