import { describe, expect, it } from 'vitest';
import { replayHumanWorkflowGate } from '../src/workflow-human-replay.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';
import type { HumanGateSignal, HumanGateState } from '../src/workflow-human-gate.js';

type HumanNodeId = 'approve-short' | 'approve-long';

const document = {
  schemaVersion: 1 as const,
  key: 'parallel-human-signal-isolation',
  version: 1,
  nodes: [
    {
      id: 'start',
      type: 'trigger' as const,
      dependsOn: [],
      config: { event: 'pull_request' as const },
    },
    {
      id: 'approve-short',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'repo_admin' as const, timeoutMs: 100 },
    },
    {
      id: 'approve-long',
      type: 'human' as const,
      dependsOn: ['start'],
      config: { requiredRole: 'repo_admin' as const, timeoutMs: 250 },
    },
    {
      id: 'finish',
      type: 'finish' as const,
      dependsOn: ['approve-short', 'approve-long'],
      config: {},
    },
  ],
};

const contentDigest = 'c'.repeat(64);
const runId = 'run-1';
const otherRunId = 'other-run';
const startTime = 1000;

const deadlines: Record<HumanNodeId, number> = {
  'approve-short': startTime + 100,
  'approve-long': startTime + 250,
};

const branchOrders: readonly (readonly [HumanNodeId, HumanNodeId])[] = [
  ['approve-short', 'approve-long'],
  ['approve-long', 'approve-short'],
];

const readyLedger: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};

const authorizedSignal = (nodeId: HumanNodeId, targetRunId = runId): HumanGateSignal => ({
  runId: targetRunId,
  nodeId,
  roleCheck: { role: 'repo_admin', allowed: true },
});

const replayBranch = (
  nodeId: HumanNodeId,
  ledger: WorkflowCompletionLedger,
  observations: readonly { at: number; signal?: HumanGateSignal }[],
  priorState?: HumanGateState,
) =>
  replayHumanWorkflowGate({
    runId,
    document,
    contentDigest,
    ledger,
    nodeId,
    observations,
    ...(priorState ? { priorState } : {}),
  });

const serializeState = (state: HumanGateState): HumanGateState =>
  JSON.parse(JSON.stringify(state)) as HumanGateState;

const assertLedgerIdentity = (
  ledger: WorkflowCompletionLedger,
  expectedRecords: WorkflowCompletionLedger['records'],
) => {
  expect(ledger.key).toBe(document.key);
  expect(ledger.version).toBe(document.version);
  expect(ledger.contentDigest).toBe(contentDigest);
  expect(ledger.records).toEqual(expectedRecords);
};

const startBothBranches = () => {
  const shortStarted = replayBranch('approve-short', readyLedger, [{ at: startTime }]);
  const longStarted = replayBranch('approve-long', readyLedger, [{ at: startTime }]);

  expect(shortStarted.state).toEqual({
    runId,
    nodeId: 'approve-short',
    requiredRole: 'repo_admin',
    startedAt: startTime,
    deadline: deadlines['approve-short'],
    status: 'pending',
  });
  expect(longStarted.state).toEqual({
    runId,
    nodeId: 'approve-long',
    requiredRole: 'repo_admin',
    startedAt: startTime,
    deadline: deadlines['approve-long'],
    status: 'pending',
  });

  const initialGraph = {
    ready: ['approve-long', 'approve-short'],
    completed: ['start'],
    waiting: ['finish'],
    prevented: [],
  };
  expect(shortStarted.graph).toEqual(initialGraph);
  expect(longStarted.graph).toEqual(initialGraph);
  assertLedgerIdentity(shortStarted.ledger, readyLedger.records);
  assertLedgerIdentity(longStarted.ledger, readyLedger.records);

  return {
    'approve-short': serializeState(shortStarted.state),
    'approve-long': serializeState(longStarted.state),
  } satisfies Record<HumanNodeId, HumanGateState>;
};

describe('parallel human signal isolation', () => {
  describe.each(branchOrders)('branch order %s then %s', (first, second) => {
    it('advances only the intended branch and prevents join when the restored sibling times out', () => {
      const savedStates = startBothBranches();
      const firstAuthorized = authorizedSignal(first);
      const secondAuthorized = authorizedSignal(second);
      const firstOtherRun = authorizedSignal(first, otherRunId);
      const secondOtherRun = authorizedSignal(second, otherRunId);

      // Equal-time signals addressed to the sibling or another run leave the target pending.
      const firstIgnored = replayBranch(
        first,
        readyLedger,
        [
          { at: 1050, signal: secondAuthorized },
          { at: 1050, signal: firstOtherRun },
          { at: 1050, signal: secondOtherRun },
        ],
        serializeState(savedStates[first]),
      );
      expect(firstIgnored.state).toEqual(savedStates[first]);
      assertLedgerIdentity(firstIgnored.ledger, readyLedger.records);
      expect(firstIgnored.graph).toEqual({
        ready: ['approve-long', 'approve-short'],
        completed: ['start'],
        waiting: ['finish'],
        prevented: [],
      });

      // Interleave equal-time sibling, other-run, and intended authorized signals for the first branch.
      const firstCompleted = replayBranch(
        first,
        firstIgnored.ledger,
        [
          { at: 1060, signal: secondAuthorized },
          { at: 1060, signal: firstOtherRun },
          { at: 1060, signal: firstAuthorized },
          { at: 1060, signal: secondAuthorized },
          { at: 1060, signal: firstOtherRun },
        ],
        serializeState(firstIgnored.state),
      );
      expect(firstCompleted.state).toEqual({
        ...savedStates[first],
        status: 'completed',
      });
      const afterFirstRecords: WorkflowCompletionLedger['records'] = [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: first, status: 'succeeded' },
      ];
      assertLedgerIdentity(firstCompleted.ledger, afterFirstRecords);
      expect(firstCompleted.graph).toEqual({
        ready: [second],
        completed: ['start', first].sort(),
        waiting: ['finish'],
        prevented: [],
      });

      // Replaying the pending sibling against the shared ledger with first-branch and other-run
      // signals leaves the sibling pending with its original deadline intact.
      const secondStillPending = replayBranch(
        second,
        firstCompleted.ledger,
        [
          { at: deadlines[second] - 1, signal: firstAuthorized },
          { at: deadlines[second] - 1, signal: secondOtherRun },
          { at: deadlines[second] - 1, signal: firstOtherRun },
        ],
        serializeState(savedStates[second]),
      );
      expect(secondStillPending.state).toEqual(savedStates[second]);
      assertLedgerIdentity(secondStillPending.ledger, afterFirstRecords);
      expect(secondStillPending.graph).toEqual(firstCompleted.graph);

      // Restore the pending sibling from serialized state and reach its exact deadline.
      // Even an authorized signal at the deadline yields incomplete and prevents the join.
      const secondTimedOut = replayBranch(
        second,
        secondStillPending.ledger,
        [
          { at: deadlines[second], signal: firstAuthorized },
          { at: deadlines[second], signal: secondOtherRun },
          { at: deadlines[second], signal: secondAuthorized },
        ],
        serializeState(secondStillPending.state),
      );
      expect(secondTimedOut.state).toEqual({
        ...savedStates[second],
        status: 'incomplete',
      });
      const afterTimeoutRecords: WorkflowCompletionLedger['records'] = [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: first, status: 'succeeded' },
        { nodeId: second, status: 'failed' },
      ];
      assertLedgerIdentity(secondTimedOut.ledger, afterTimeoutRecords);
      expect(secondTimedOut.graph).toEqual({
        ready: [],
        completed: ['approve-long', 'approve-short', 'start'],
        waiting: [],
        prevented: ['finish'],
      });
      expect(secondTimedOut.graph.prevented).toContain('finish');
      expect(secondTimedOut.graph.ready).not.toContain('finish');

      // Late signals after timeout cannot reverse the incomplete outcome or duplicate ledger records.
      const secondLateReplay = replayBranch(
        second,
        secondTimedOut.ledger,
        [
          { at: deadlines[second] + 50, signal: secondAuthorized },
          { at: deadlines[second] + 50, signal: firstAuthorized },
          { at: deadlines[second] + 50, signal: secondOtherRun },
        ],
        serializeState(secondTimedOut.state),
      );
      expect(secondLateReplay).toEqual(secondTimedOut);
      assertLedgerIdentity(secondLateReplay.ledger, afterTimeoutRecords);
    });

    it('satisfies the join in the control case when both branches are authorized before timeout', () => {
      const savedStates = startBothBranches();
      const firstAuthorized = authorizedSignal(first);
      const secondAuthorized = authorizedSignal(second);
      const firstOtherRun = authorizedSignal(first, otherRunId);
      const secondOtherRun = authorizedSignal(second, otherRunId);

      const firstCompleted = replayBranch(
        first,
        readyLedger,
        [
          { at: 1050, signal: secondAuthorized },
          { at: 1050, signal: firstOtherRun },
          { at: 1050, signal: firstAuthorized },
        ],
        serializeState(savedStates[first]),
      );
      expect(firstCompleted.state).toEqual({
        ...savedStates[first],
        status: 'completed',
      });
      const afterFirstRecords: WorkflowCompletionLedger['records'] = [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: first, status: 'succeeded' },
      ];
      assertLedgerIdentity(firstCompleted.ledger, afterFirstRecords);
      expect(firstCompleted.graph).toEqual({
        ready: [second],
        completed: ['start', first].sort(),
        waiting: ['finish'],
        prevented: [],
      });

      // Restore the sibling from serialized state and authorize before the earlier deadline (1100).
      const secondCompleted = replayBranch(
        second,
        firstCompleted.ledger,
        [
          { at: 1099, signal: firstAuthorized },
          { at: 1099, signal: secondOtherRun },
          { at: 1099, signal: secondAuthorized },
        ],
        serializeState(savedStates[second]),
      );
      expect(secondCompleted.state).toEqual({
        ...savedStates[second],
        status: 'completed',
      });
      const bothSucceededRecords: WorkflowCompletionLedger['records'] = [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: first, status: 'succeeded' },
        { nodeId: second, status: 'succeeded' },
      ];
      assertLedgerIdentity(secondCompleted.ledger, bothSucceededRecords);
      expect(secondCompleted.graph).toEqual({
        ready: ['finish'],
        completed: ['approve-long', 'approve-short', 'start'],
        waiting: [],
        prevented: [],
      });

      // Terminal replay for either branch stays idempotent under cross-node and cross-run signals.
      for (const [nodeId, terminalState] of [
        [first, firstCompleted.state],
        [second, secondCompleted.state],
      ] as const) {
        const replayed = replayBranch(
          nodeId,
          secondCompleted.ledger,
          [
            { at: 1300, signal: authorizedSignal(first) },
            { at: 1300, signal: authorizedSignal(second) },
            { at: 1300, signal: authorizedSignal(nodeId, otherRunId) },
          ],
          serializeState(terminalState),
        );
        expect(replayed.state).toEqual(terminalState);
        assertLedgerIdentity(replayed.ledger, bothSucceededRecords);
        expect(replayed.graph).toEqual(secondCompleted.graph);
      }
    });
  });

  it('rejects restoring a saved branch state under the sibling node id or another run id without mutating inputs', () => {
    const savedStates = startBothBranches();
    const shortState = serializeState(savedStates['approve-short']);
    const ledgerSnapshot = structuredClone(readyLedger);
    const shortBefore = structuredClone(shortState);
    const ledgerBefore = structuredClone(ledgerSnapshot);

    expect(() =>
      replayBranch(
        'approve-long',
        ledgerSnapshot,
        [{ at: 1050, signal: authorizedSignal('approve-long') }],
        shortState,
      ),
    ).toThrow('Restored human gate does not match run and pinned node');
    expect(shortState).toEqual(shortBefore);
    expect(ledgerSnapshot).toEqual(ledgerBefore);

    expect(() =>
      replayHumanWorkflowGate({
        runId: otherRunId,
        document,
        contentDigest,
        ledger: ledgerSnapshot,
        nodeId: 'approve-short',
        priorState: shortState,
        observations: [{ at: 1050, signal: authorizedSignal('approve-short', otherRunId) }],
      }),
    ).toThrow('Restored human gate does not match run and pinned node');
    expect(shortState).toEqual(shortBefore);
    expect(ledgerSnapshot).toEqual(ledgerBefore);
  });
});
