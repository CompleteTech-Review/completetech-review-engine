import { describe, expect, it } from 'vitest';
import { replayHumanWorkflowGate } from '../src/workflow-human-replay.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';
import type { HumanGateSignal, HumanGateState } from '../src/workflow-human-gate.js';

const document = {
  schemaVersion: 1 as const,
  key: 'human-terminal-ledger-replay',
  version: 1,
  nodes: [
    {
      id: 'start',
      type: 'trigger' as const,
      dependsOn: [],
      config: { event: 'pull_request' as const },
    },
    {
      id: 'approve-primary',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
    },
    {
      id: 'approve-secondary',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
    },
    {
      id: 'finish',
      type: 'finish' as const,
      dependsOn: ['approve-primary', 'approve-secondary'],
      config: {},
    },
  ],
};
const contentDigest = 'b'.repeat(64);
const emptyLedger = {
  key: document.key,
  version: document.version,
  contentDigest,
  records: [] as WorkflowCompletionLedger['records'],
};
const readyLedger: WorkflowCompletionLedger = {
  ...emptyLedger,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};
const primarySignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'approve-primary',
  roleCheck: { role: 'repo_admin', allowed: true },
};
const secondarySignal: HumanGateSignal = {
  runId: 'run-1',
  nodeId: 'approve-secondary',
  roleCheck: { role: 'repo_admin', allowed: true },
};

const replayNode = (
  nodeId: 'approve-primary' | 'approve-secondary',
  ledger: WorkflowCompletionLedger,
  observations: readonly { at: number; signal?: HumanGateSignal }[],
  priorState?: HumanGateState,
) =>
  replayHumanWorkflowGate({
    runId: 'run-1',
    document,
    contentDigest,
    ledger,
    nodeId,
    observations,
    ...(priorState ? { priorState } : {}),
  });

const savePrimarySuccess = () => {
  const started = replayNode('approve-primary', readyLedger, [{ at: 1000 }]);
  return replayNode(
    'approve-primary',
    readyLedger,
    [{ at: 1099, signal: primarySignal }],
    started.state,
  );
};

const saveSecondaryTimeout = () => {
  const started = replayNode('approve-secondary', readyLedger, [{ at: 2000 }]);
  return replayNode(
    'approve-secondary',
    readyLedger,
    [{ at: 2100, signal: secondarySignal }],
    started.state,
  );
};

describe('human terminal ledger replay', () => {
  it('keeps a completed human node terminal with one ledger record under duplicate and conflicting late signals', () => {
    const saved = savePrimarySuccess();
    expect(saved.state).toMatchObject({
      runId: 'run-1',
      nodeId: 'approve-primary',
      requiredRole: 'repo_admin',
      startedAt: 1000,
      deadline: 1100,
      status: 'completed',
    });
    expect(saved.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'approve-primary', status: 'succeeded' },
    ]);
    expect(saved.graph.ready).toEqual(['approve-secondary']);
    expect(saved.graph.prevented).not.toContain('finish');
    expect(saved.graph.completed).not.toContain('finish');

    const replayed = replayNode(
      'approve-primary',
      saved.ledger,
      [
        { at: 1099, signal: primarySignal },
        { at: 1100 },
        {
          at: 1100,
          signal: { ...primarySignal, roleCheck: { role: 'repo_admin', allowed: false } },
        },
        {
          at: 1150,
          signal: { ...primarySignal, roleCheck: { role: 'contributor_reviewer', allowed: true } },
        },
        { at: 1150, signal: { ...primarySignal, runId: 'other-run' } },
        { at: 1200, signal: secondarySignal },
        { at: 1200, signal: primarySignal },
      ],
      saved.state,
    );

    expect(replayed).toEqual(saved);
    expect(replayed.ledger.records.filter((record) => record.nodeId === 'approve-primary')).toEqual(
      [{ nodeId: 'approve-primary', status: 'succeeded' }],
    );
    expect(replayed.graph.ready).toEqual(saved.graph.ready);
    expect(replayed.graph.prevented).toEqual(saved.graph.prevented);
    expect(replayed.graph.completed).toEqual(saved.graph.completed);
  });

  it('keeps a timed-out human node terminal with one ledger record under duplicate and conflicting late signals', () => {
    const saved = saveSecondaryTimeout();
    expect(saved.state).toMatchObject({
      runId: 'run-1',
      nodeId: 'approve-secondary',
      requiredRole: 'repo_admin',
      startedAt: 2000,
      deadline: 2100,
      status: 'incomplete',
    });
    expect(saved.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'approve-secondary', status: 'failed' },
    ]);
    expect(saved.graph.ready).toEqual(['approve-primary']);
    expect(saved.graph.prevented).toContain('finish');
    expect(saved.graph.completed).not.toContain('finish');

    const replayed = replayNode(
      'approve-secondary',
      saved.ledger,
      [
        { at: 2100, signal: secondarySignal },
        { at: 2101, signal: secondarySignal },
        {
          at: 2105,
          signal: { ...secondarySignal, roleCheck: { role: 'repo_admin', allowed: false } },
        },
        {
          at: 2110,
          signal: {
            ...secondarySignal,
            roleCheck: { role: 'contributor_reviewer', allowed: true },
          },
        },
        { at: 2110, signal: { ...secondarySignal, runId: 'other-run' } },
        { at: 2200, signal: primarySignal },
        { at: 2200 },
      ],
      saved.state,
    );

    expect(replayed).toEqual(saved);
    expect(
      replayed.ledger.records.filter((record) => record.nodeId === 'approve-secondary'),
    ).toEqual([{ nodeId: 'approve-secondary', status: 'failed' }]);
    expect(replayed.graph.ready).toEqual(saved.graph.ready);
    expect(replayed.graph.prevented).toEqual(saved.graph.prevented);
    expect(replayed.graph.completed).toEqual(saved.graph.completed);
  });

  it('rejects a completed human state with a missing or opposite ledger record without mutating inputs', () => {
    const saved = savePrimarySuccess();
    const missingLedger = structuredClone(readyLedger);
    const oppositeLedger: WorkflowCompletionLedger = {
      ...emptyLedger,
      records: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'approve-primary', status: 'failed' },
      ],
    };

    for (const badLedger of [missingLedger, oppositeLedger]) {
      const stateSnapshot = structuredClone(saved.state);
      const ledgerSnapshot = structuredClone(badLedger);
      const stateBefore = structuredClone(stateSnapshot);
      const ledgerBefore = structuredClone(ledgerSnapshot);

      expect(() =>
        replayNode(
          'approve-primary',
          ledgerSnapshot,
          [{ at: 1200, signal: primarySignal }],
          stateSnapshot,
        ),
      ).toThrow('Terminal human gate does not match completion ledger');
      expect(stateSnapshot).toEqual(stateBefore);
      expect(ledgerSnapshot).toEqual(ledgerBefore);
    }
  });

  it('rejects a timed-out human state with a missing or opposite ledger record without mutating inputs', () => {
    const saved = saveSecondaryTimeout();
    const missingLedger = structuredClone(readyLedger);
    const oppositeLedger: WorkflowCompletionLedger = {
      ...emptyLedger,
      records: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'approve-secondary', status: 'succeeded' },
      ],
    };

    for (const badLedger of [missingLedger, oppositeLedger]) {
      const stateSnapshot = structuredClone(saved.state);
      const ledgerSnapshot = structuredClone(badLedger);
      const stateBefore = structuredClone(stateSnapshot);
      const ledgerBefore = structuredClone(ledgerSnapshot);

      expect(() =>
        replayNode(
          'approve-secondary',
          ledgerSnapshot,
          [{ at: 2200, signal: secondarySignal }],
          stateSnapshot,
        ),
      ).toThrow('Terminal human gate does not match completion ledger');
      expect(stateSnapshot).toEqual(stateBefore);
      expect(ledgerSnapshot).toEqual(ledgerBefore);
    }
  });

  it('rejects substituting the other human node record even when both roles match', () => {
    const primarySaved = savePrimarySuccess();
    const secondarySaved = saveSecondaryTimeout();

    const otherNodeSucceededLedger: WorkflowCompletionLedger = {
      ...emptyLedger,
      records: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'approve-secondary', status: 'succeeded' },
      ],
    };
    const otherNodeFailedLedger: WorkflowCompletionLedger = {
      ...emptyLedger,
      records: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'approve-primary', status: 'failed' },
      ],
    };

    for (const [nodeId, state, otherLedger, signal] of [
      ['approve-primary', primarySaved.state, secondarySaved.ledger, primarySignal],
      ['approve-primary', primarySaved.state, otherNodeSucceededLedger, primarySignal],
      ['approve-secondary', secondarySaved.state, primarySaved.ledger, secondarySignal],
      ['approve-secondary', secondarySaved.state, otherNodeFailedLedger, secondarySignal],
    ] as const) {
      const stateSnapshot = structuredClone(state);
      const ledgerSnapshot = structuredClone(otherLedger);
      const stateBefore = structuredClone(stateSnapshot);
      const ledgerBefore = structuredClone(ledgerSnapshot);

      expect(() =>
        replayNode(nodeId, ledgerSnapshot, [{ at: state.deadline + 50, signal }], stateSnapshot),
      ).toThrow('Terminal human gate does not match completion ledger');
      expect(stateSnapshot).toEqual(stateBefore);
      expect(ledgerSnapshot).toEqual(ledgerBefore);
    }
  });
});
