import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  evaluateWorkflowConsensus,
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowConsensusVote,
  type WorkflowDocument,
  type WorkflowGraphReplay,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import { dispatchWorkflowBranch } from '../src/branch-dispatch.js';
import type { PinnedNodeCompletionSnapshot } from '../src/resume-pinned-node.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';
import {
  runWorkflowSerialReplay,
  type WorkflowSerialReplayStore,
} from '../src/workflow-serial-replay.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const versionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'run-branch-serial-parity';
const digest = 'b'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };

const finding = {
  id: 'finding-blocker',
  fingerprint: 'fp-blocker',
  agentId: 'producer',
  title: 'Reproduced request failure',
  body: 'The test reproduces a request failure.',
  severity: 'blocker' as const,
  evidenceLevel: 'test_reproduced' as const,
  confidence: 0.95,
  file: 'src/request.ts',
  line: 12,
  status: 'open' as const,
  headSha: 'a'.repeat(40),
};

const siblingIds = ['a', 'b', 'c'] as const;
type SiblingId = (typeof siblingIds)[number];

const roster = siblingIds.map((id) => ({
  predecessorId: id,
  agentId: `agent-${id}`,
}));

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'branch-consensus-finish',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fork', type: 'parallel_branch', dependsOn: ['start'], config: { maxConcurrency: 3 } },
    ...(['a', 'b'] as const).map((id) => ({
      id,
      type: 'routing' as const,
      dependsOn: ['fork'],
      config: { preset: id },
    })),
    {
      id: 'c',
      type: 'shared_scanner',
      dependsOn: ['fork'],
      config: { scanner: 'synthetic-vote', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    { id: 'join', type: 'consensus', dependsOn: ['a', 'b', 'c'], config: { strategy: 'all' } },
    { id: 'finish', type: 'finish', dependsOn: ['join'], config: {} },
  ],
});

const consensusNode = document.nodes.find((node) => node.id === 'join') as Extract<
  (typeof document.nodes)[number],
  { type: 'consensus' }
>;

const selection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: document.key,
  expectedDigest: digest,
};

const votesByNode: Record<SiblingId, WorkflowConsensusVote['vote']> = {
  a: 'agree',
  b: 'disagree',
  c: 'agree',
};

const detachedCopy = (value: unknown): unknown => deserialize(serialize(value));
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const initialLedger = (): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
});

const initialOutputs = (): Record<string, unknown> => ({
  start: { type: 'pull_request', admitted: true },
});

const votePayload = (id: SiblingId, vote: WorkflowConsensusVote['vote']) => ({
  status: 'completed',
  predecessorId: id,
  agentId: `agent-${id}`,
  findingId: finding.id,
  vote,
});

const sortRecords = (ledger: WorkflowCompletionLedger) =>
  [...ledger.records].sort((left, right) =>
    left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0,
  );

const replaySummary = (replay: WorkflowGraphReplay) => ({
  completed: [...replay.completed],
  ready: [...replay.ready],
  waiting: [...replay.waiting],
  prevented: [...replay.prevented],
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createInMemoryStore(
  graph: WorkflowDocument,
  contentDigest: string,
  seed?: PinnedNodeCompletionSnapshot,
) {
  let stored: PinnedNodeCompletionSnapshot = seed
    ? (detachedCopy(seed) as PinnedNodeCompletionSnapshot)
    : {
        ledger: {
          tenantId,
          runId,
          versionId,
          ledger: detachedCopy(initialLedger()) as WorkflowCompletionLedger,
        },
        outputs: {
          tenantId,
          runId,
          versionId,
          values: detachedCopy(initialOutputs()) as Record<string, unknown>,
        },
      };
  let reads = 0;
  let commits = 0;

  const store: WorkflowSerialReplayStore = {
    async readSnapshot() {
      reads += 1;
      return detachedCopy(stored) as PinnedNodeCompletionSnapshot;
    },
    async compareAndCommit(request) {
      commits += 1;
      if (
        request.tenantId !== stored.ledger.tenantId ||
        request.runId !== stored.ledger.runId ||
        request.versionId !== stored.ledger.versionId
      ) {
        return 'conflict';
      }
      if (JSON.stringify(request.expectedLedger) !== JSON.stringify(stored.ledger.ledger)) {
        return 'conflict';
      }
      if (
        request.ledger.key !== graph.key ||
        request.ledger.version !== graph.version ||
        request.ledger.contentDigest !== contentDigest
      ) {
        return 'conflict';
      }
      stored = {
        ledger: {
          tenantId: request.tenantId,
          runId: request.runId,
          versionId: request.versionId,
          ledger: detachedCopy(request.ledger) as WorkflowCompletionLedger,
        },
        outputs: {
          tenantId: request.tenantId,
          runId: request.runId,
          versionId: request.versionId,
          values: detachedCopy(request.outputs) as Record<string, unknown>,
        },
      };
      return 'committed';
    },
  };

  return {
    store,
    snapshot: () => detachedCopy(stored) as PinnedNodeCompletionSnapshot,
    getReads: () => reads,
    getCommits: () => commits,
  };
}

interface PathEvidence {
  outputs: Record<string, unknown>;
  records: WorkflowCompletionLedger['records'];
  votesPassedToConsensus: WorkflowConsensusVote[];
  dependencyKeysBySibling: Record<string, string[]>;
  afterForkReplay: ReturnType<typeof replaySummary>;
  afterJoinReplay: ReturnType<typeof replaySummary>;
  afterFinishReplay: ReturnType<typeof replaySummary>;
  finishDecision: ReturnType<typeof evaluateWorkflowConsensus>['decision'];
  finishOutput: unknown;
  siblingCallCounts: Record<SiblingId, number>;
  consensusCallCount: number;
}

function makeConsensusRecorder(evidence: {
  votesPassedToConsensus: WorkflowConsensusVote[];
  consensusCallCount: number;
}) {
  return vi.fn(({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => {
    evidence.consensusCallCount += 1;
    const votes = siblingIds.map((id) => {
      const child = dependencies[id] as WorkflowConsensusVote;
      return {
        predecessorId: id,
        agentId: child.agentId,
        findingId: child.findingId,
        vote: child.vote,
      };
    });
    evidence.votesPassedToConsensus = detachedCopy(votes) as WorkflowConsensusVote[];
    return evaluateWorkflowConsensus({
      node: consensusNode,
      roster,
      finding,
      votes,
    });
  });
}

async function runParallelPath(order: readonly SiblingId[]): Promise<PathEvidence> {
  const tracker = {
    votesPassedToConsensus: [] as WorkflowConsensusVote[],
    consensusCallCount: 0,
  };
  const siblingCallCounts: Record<SiblingId, number> = { a: 0, b: 0, c: 0 };
  const dependencyKeysBySibling: Record<string, string[]> = {};
  const gates = new Map<SiblingId, Deferred<unknown>>();
  const consensusHandler = makeConsensusRecorder(tracker);

  const router = vi.fn(
    ({
      preset,
      dependencies,
    }: {
      preset: string;
      dependencies: Readonly<Record<string, unknown>>;
    }) => {
      const id = preset as SiblingId;
      siblingCallCounts[id] += 1;
      dependencyKeysBySibling[id] = Object.keys(dependencies).sort();
      const gate = createDeferred<unknown>();
      gates.set(id, gate);
      return gate.promise;
    },
  );
  const scanner = vi.fn(({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => {
    siblingCallCounts.c += 1;
    dependencyKeysBySibling.c = Object.keys(dependencies).sort();
    const gate = createDeferred<unknown>();
    gates.set('c', gate);
    return gate.promise;
  });

  const branchPromise = dispatchWorkflowBranch({
    document,
    contentDigest: digest,
    ledger: initialLedger(),
    nodeId: 'fork',
    event,
    outputs: initialOutputs(),
    copyOutput: detachedCopy,
    router,
    handlers: {
      parallel_branch: () => 'fork',
      shared_scanner: scanner,
      consensus: consensusHandler,
    },
  });

  await tick();
  expect([...gates.keys()].sort()).toEqual(['a', 'b', 'c']);
  expect(tracker.consensusCallCount).toBe(0);

  for (const [index, id] of order.entries()) {
    gates.get(id)!.resolve(votePayload(id, votesByNode[id]));
    await tick();
    if (index < order.length - 1) {
      expect(tracker.consensusCallCount).toBe(0);
    }
  }

  const branchResult = await branchPromise;
  expect(branchResult.unavailable).toEqual([]);
  expect(branchResult.errors).toEqual([]);
  expect(branchResult.cancelled).toBe(false);
  const afterForkReplay = replaySummary(replayWorkflowGraph(document, digest, branchResult.ledger));
  expect(afterForkReplay.ready).toEqual(['join']);
  expect(afterForkReplay.ready).not.toContain('finish');
  expect(tracker.consensusCallCount).toBe(0);

  const joinResult = await dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger: branchResult.ledger,
    nodeId: 'join',
    event,
    outputs: branchResult.outputs,
    copyOutput: detachedCopy,
    handlers: { consensus: consensusHandler },
  });
  expect(joinResult).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
  if (joinResult.kind !== 'executed' || joinResult.outcome !== 'succeeded') {
    throw new Error('parallel join did not succeed');
  }

  const afterJoinLedger: WorkflowCompletionLedger = {
    ...branchResult.ledger,
    records: [...branchResult.ledger.records, joinResult.record],
  };
  const afterJoinOutputs: Record<string, unknown> = {
    ...branchResult.outputs,
    join: joinResult.output,
  };
  const afterJoinReplay = replaySummary(replayWorkflowGraph(document, digest, afterJoinLedger));
  expect(afterJoinReplay.ready).toEqual(['finish']);

  const finishDecision = (joinResult.output as ReturnType<typeof evaluateWorkflowConsensus>)
    .decision;
  const finishResult = await dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger: afterJoinLedger,
    nodeId: 'finish',
    event,
    outputs: afterJoinOutputs,
    copyOutput: detachedCopy,
    finish: {
      decision: finishDecision,
      requiredSpecialists: [],
      specialistOutputs: [],
    },
  });
  expect(finishResult).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
  if (finishResult.kind !== 'executed' || finishResult.outcome !== 'succeeded') {
    throw new Error('parallel finish did not succeed');
  }

  const finalLedger: WorkflowCompletionLedger = {
    ...afterJoinLedger,
    records: [...afterJoinLedger.records, finishResult.record],
  };
  const finalOutputs: Record<string, unknown> = {
    ...afterJoinOutputs,
    finish: finishResult.output,
  };
  const afterFinishReplay = replaySummary(replayWorkflowGraph(document, digest, finalLedger));

  return {
    outputs: detachedCopy(finalOutputs) as Record<string, unknown>,
    records: sortRecords(finalLedger),
    votesPassedToConsensus: tracker.votesPassedToConsensus,
    dependencyKeysBySibling,
    afterForkReplay,
    afterJoinReplay,
    afterFinishReplay,
    finishDecision: detachedCopy(finishDecision) as PathEvidence['finishDecision'],
    finishOutput: detachedCopy(finishResult.output),
    siblingCallCounts,
    consensusCallCount: tracker.consensusCallCount,
  };
}

async function runSerialPath(): Promise<{
  evidence: PathEvidence;
  legOneDispatched: string[];
  legTwoDispatched: string[];
  maxConcurrentSiblings: number;
}> {
  const tracker = {
    votesPassedToConsensus: [] as WorkflowConsensusVote[],
    consensusCallCount: 0,
  };
  const siblingCallCounts: Record<SiblingId, number> = { a: 0, b: 0, c: 0 };
  const dependencyKeysBySibling: Record<string, string[]> = {};
  const consensusHandler = makeConsensusRecorder(tracker);
  let activeSiblings = 0;
  let maxConcurrentSiblings = 0;

  const resolveSiblingWithDeferred = (
    id: SiblingId,
    dependencies: Readonly<Record<string, unknown>>,
  ) => {
    siblingCallCounts[id] += 1;
    dependencyKeysBySibling[id] = Object.keys(dependencies).sort();
    activeSiblings += 1;
    maxConcurrentSiblings = Math.max(maxConcurrentSiblings, activeSiblings);
    const gate = createDeferred<unknown>();
    queueMicrotask(() => {
      activeSiblings -= 1;
      gate.resolve(votePayload(id, votesByNode[id]));
    });
    return gate.promise;
  };

  const memory = createInMemoryStore(document, digest);
  const legOne = await runWorkflowSerialReplay({
    selection,
    runId,
    document,
    contentDigest: digest,
    event,
    copyOutput: detachedCopy,
    store: memory.store,
    router: ({ preset, dependencies }) =>
      resolveSiblingWithDeferred(preset as SiblingId, dependencies),
    handlers: {
      parallel_branch: () => 'fork',
      shared_scanner: ({ dependencies }) => resolveSiblingWithDeferred('c', dependencies),
      consensus: consensusHandler,
    },
  });

  // Finish handler is intentionally omitted on leg one so the decision passed
  // to finish is derived from the actual consensus output stored by join.
  expect(legOne.reason).toBe('paused_unavailable');
  expect(legOne.dispatchedNodeIds).toEqual(['fork', 'a', 'b', 'c', 'join']);
  expect(legOne.unavailableNodeIds).toEqual(['finish']);
  const afterJoinReplay = replaySummary(legOne.replay);
  expect(afterJoinReplay.ready).toEqual(['finish']);

  const storedAfterJoin = memory.snapshot();
  const forkAndSiblingsLedger: WorkflowCompletionLedger = {
    key: document.key,
    version: document.version,
    contentDigest: digest,
    records: storedAfterJoin.ledger.ledger.records.filter((record) => record.nodeId !== 'join'),
  };
  const afterForkReplay = replaySummary(
    replayWorkflowGraph(document, digest, forkAndSiblingsLedger),
  );
  const joinOutput = storedAfterJoin.outputs.values.join as ReturnType<
    typeof evaluateWorkflowConsensus
  >;
  const finishDecision = joinOutput.decision;

  const legTwo = await runWorkflowSerialReplay({
    selection,
    runId,
    document,
    contentDigest: digest,
    event,
    copyOutput: detachedCopy,
    store: memory.store,
    finish: {
      decision: finishDecision,
      requiredSpecialists: [],
      specialistOutputs: [],
    },
  });
  expect(legTwo.reason).toBe('complete');
  expect(legTwo.dispatchedNodeIds).toEqual(['finish']);
  const afterFinishReplay = replaySummary(legTwo.replay);

  return {
    evidence: {
      outputs: detachedCopy(legTwo.snapshot.outputs.values) as Record<string, unknown>,
      records: sortRecords(legTwo.snapshot.ledger.ledger),
      votesPassedToConsensus: tracker.votesPassedToConsensus,
      dependencyKeysBySibling,
      afterForkReplay,
      afterJoinReplay,
      afterFinishReplay,
      finishDecision: detachedCopy(finishDecision) as PathEvidence['finishDecision'],
      finishOutput: detachedCopy(legTwo.snapshot.outputs.values.finish),
      siblingCallCounts,
      consensusCallCount: tracker.consensusCallCount,
    },
    legOneDispatched: legOne.dispatchedNodeIds,
    legTwoDispatched: legTwo.dispatchedNodeIds,
    maxConcurrentSiblings,
  };
}

function assertParity(actual: PathEvidence, baseline: PathEvidence) {
  expect(actual.outputs).toEqual(baseline.outputs);
  expect(actual.records).toEqual(baseline.records);
  expect(actual.votesPassedToConsensus).toEqual(baseline.votesPassedToConsensus);
  expect(actual.dependencyKeysBySibling).toEqual({
    a: ['fork'],
    b: ['fork'],
    c: ['fork'],
  });
  expect(actual.afterForkReplay).toEqual(baseline.afterForkReplay);
  expect(actual.afterJoinReplay).toEqual(baseline.afterJoinReplay);
  expect(actual.afterFinishReplay).toEqual(baseline.afterFinishReplay);
  expect(actual.finishDecision).toEqual(baseline.finishDecision);
  expect(actual.finishOutput).toEqual(baseline.finishOutput);
  expect(actual.siblingCallCounts).toEqual({ a: 1, b: 1, c: 1 });
  expect(actual.consensusCallCount).toBe(1);
}

describe('branch parallel vs serial join parity', () => {
  it('agrees across sibling resolution orders and serial replay', async () => {
    const parallelForward = await runParallelPath(['a', 'b', 'c']);
    const parallelReverse = await runParallelPath(['c', 'b', 'a']);
    const serial = await runSerialPath();

    expect(parallelForward.finishDecision).toMatchObject({
      outcome: 'blocking',
      blocking: true,
      voteSummary: { agree: 2, disagree: 1, abstain: 0, total: 3 },
    });
    expect(parallelForward.finishOutput).toMatchObject({
      state: 'changes_requested',
      blocking: true,
    });
    expect(parallelForward.outputs.join).toMatchObject({
      outcome: 'unresolved',
      reproducedBlocker: true,
      decision: { outcome: 'blocking', blocking: true },
    });
    expect(serial.maxConcurrentSiblings).toBe(1);
    expect(serial.legOneDispatched).toEqual(['fork', 'a', 'b', 'c', 'join']);
    expect(serial.legTwoDispatched).toEqual(['finish']);

    assertParity(parallelReverse, parallelForward);
    assertParity(serial.evidence, parallelForward);
  });

  it('matches after interrupting the serial run after one sibling and reconstructing from detached data', async () => {
    const parallelBaseline = await runParallelPath(['c', 'b', 'a']);
    const storeOne = createInMemoryStore(document, digest);
    const firstTracker = {
      votesPassedToConsensus: [] as WorkflowConsensusVote[],
      consensusCallCount: 0,
    };
    const firstSiblingCalls: Record<SiblingId, number> = { a: 0, b: 0, c: 0 };

    const interrupted = await runWorkflowSerialReplay({
      selection,
      runId,
      document,
      contentDigest: digest,
      event,
      copyOutput: detachedCopy,
      store: storeOne.store,
      maxSteps: 2,
      router: ({ preset }) => {
        const id = preset as SiblingId;
        firstSiblingCalls[id] += 1;
        return votePayload(id, votesByNode[id]);
      },
      handlers: {
        parallel_branch: () => 'fork',
        shared_scanner: () => {
          firstSiblingCalls.c += 1;
          return votePayload('c', votesByNode.c);
        },
        consensus: makeConsensusRecorder(firstTracker),
      },
    });

    expect(interrupted.reason).toBe('paused_step_limit');
    expect(interrupted.dispatchedNodeIds).toEqual(['fork', 'a']);
    expect(firstSiblingCalls).toEqual({ a: 1, b: 0, c: 0 });
    expect(firstTracker.consensusCallCount).toBe(0);
    expect(interrupted.replay.ready).toEqual(['b', 'c']);
    expect(interrupted.replay.ready).not.toContain('join');
    expect(interrupted.replay.ready).not.toContain('finish');

    // Reconstruct a brand-new store purely from detached persisted bytes.
    const serialized = JSON.stringify(storeOne.snapshot());
    const reconstructedSeed = JSON.parse(serialized) as PinnedNodeCompletionSnapshot;
    const storeTwo = createInMemoryStore(document, digest, reconstructedSeed);

    const secondTracker = {
      votesPassedToConsensus: [] as WorkflowConsensusVote[],
      consensusCallCount: 0,
    };
    const secondSiblingCalls: Record<SiblingId, number> = { a: 0, b: 0, c: 0 };
    const dependencyKeysBySibling: Record<string, string[]> = { a: ['fork'] };

    const resumedToJoin = await runWorkflowSerialReplay({
      selection,
      runId,
      document,
      contentDigest: digest,
      event,
      copyOutput: detachedCopy,
      store: storeTwo.store,
      router: ({ preset, dependencies }) => {
        const id = preset as SiblingId;
        secondSiblingCalls[id] += 1;
        dependencyKeysBySibling[id] = Object.keys(dependencies).sort();
        return votePayload(id, votesByNode[id]);
      },
      handlers: {
        parallel_branch: () => {
          throw new Error('fork must not re-run');
        },
        shared_scanner: ({ dependencies }) => {
          secondSiblingCalls.c += 1;
          dependencyKeysBySibling.c = Object.keys(dependencies).sort();
          return votePayload('c', votesByNode.c);
        },
        consensus: makeConsensusRecorder(secondTracker),
      },
    });

    expect(resumedToJoin.reason).toBe('paused_unavailable');
    expect(resumedToJoin.dispatchedNodeIds).toEqual(['b', 'c', 'join']);
    expect(resumedToJoin.unavailableNodeIds).toEqual(['finish']);
    expect(secondSiblingCalls).toEqual({ a: 0, b: 1, c: 1 });
    expect(secondTracker.consensusCallCount).toBe(1);
    expect(resumedToJoin.replay.ready).toEqual(['finish']);

    const forkAndSiblingsLedger: WorkflowCompletionLedger = {
      key: document.key,
      version: document.version,
      contentDigest: digest,
      records: resumedToJoin.snapshot.ledger.ledger.records.filter(
        (record) => record.nodeId !== 'join',
      ),
    };
    const afterForkReplay = replaySummary(
      replayWorkflowGraph(document, digest, forkAndSiblingsLedger),
    );
    const finishDecision = (
      resumedToJoin.snapshot.outputs.values.join as ReturnType<typeof evaluateWorkflowConsensus>
    ).decision;

    const resumedFinish = await runWorkflowSerialReplay({
      selection,
      runId,
      document,
      contentDigest: digest,
      event,
      copyOutput: detachedCopy,
      store: storeTwo.store,
      finish: {
        decision: finishDecision,
        requiredSpecialists: [],
        specialistOutputs: [],
      },
    });
    expect(resumedFinish.reason).toBe('complete');
    expect(resumedFinish.dispatchedNodeIds).toEqual(['finish']);

    assertParity(
      {
        outputs: detachedCopy(resumedFinish.snapshot.outputs.values) as Record<string, unknown>,
        records: sortRecords(resumedFinish.snapshot.ledger.ledger),
        votesPassedToConsensus: secondTracker.votesPassedToConsensus,
        dependencyKeysBySibling,
        afterForkReplay,
        afterJoinReplay: replaySummary(resumedToJoin.replay),
        afterFinishReplay: replaySummary(resumedFinish.replay),
        finishDecision,
        finishOutput: detachedCopy(resumedFinish.snapshot.outputs.values.finish),
        siblingCallCounts: {
          a: firstSiblingCalls.a + secondSiblingCalls.a,
          b: firstSiblingCalls.b + secondSiblingCalls.b,
          c: firstSiblingCalls.c + secondSiblingCalls.c,
        },
        consensusCallCount: firstTracker.consensusCallCount + secondTracker.consensusCallCount,
      },
      parallelBaseline,
    );
  });

  it('matches when a sibling is unavailable on both paths and later recovered from detached data', async () => {
    const parallelBaseline = await runParallelPath(['a', 'b', 'c']);

    // Parallel unavailable then recovered
    const pTracker = {
      votesPassedToConsensus: [] as WorkflowConsensusVote[],
      consensusCallCount: 0,
    };
    const pSiblingCalls: Record<SiblingId, number> = { a: 0, b: 0, c: 0 };
    const pDependencyKeys: Record<string, string[]> = {};
    const pConsensus = makeConsensusRecorder(pTracker);

    const pPartial = await dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: initialLedger(),
      nodeId: 'fork',
      event,
      outputs: initialOutputs(),
      copyOutput: detachedCopy,
      router: ({ preset, dependencies }) => {
        const id = preset as SiblingId;
        pSiblingCalls[id] += 1;
        pDependencyKeys[id] = Object.keys(dependencies).sort();
        return votePayload(id, votesByNode[id]);
      },
      handlers: {
        parallel_branch: () => 'fork',
        consensus: pConsensus,
      },
    });
    expect(pPartial.unavailable).toEqual(['c']);
    expect(pTracker.consensusCallCount).toBe(0);
    expect(pPartial.replay.ready).toEqual(['c']);
    expect(pPartial.replay.ready).not.toContain('join');
    expect(pPartial.replay.ready).not.toContain('finish');

    const detachedParallelLedger = JSON.parse(
      JSON.stringify(pPartial.ledger),
    ) as WorkflowCompletionLedger;
    const detachedParallelOutputs = JSON.parse(JSON.stringify(pPartial.outputs)) as Record<
      string,
      unknown
    >;

    const pRecovered = await dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: detachedParallelLedger,
      nodeId: 'fork',
      event,
      outputs: detachedParallelOutputs,
      copyOutput: detachedCopy,
      router: ({ preset }) => {
        pSiblingCalls[preset as SiblingId] += 1;
        throw new Error(`completed sibling ${preset} must not re-run`);
      },
      handlers: {
        parallel_branch: () => {
          throw new Error('fork must not re-run');
        },
        shared_scanner: ({ dependencies }) => {
          pSiblingCalls.c += 1;
          pDependencyKeys.c = Object.keys(dependencies).sort();
          return votePayload('c', votesByNode.c);
        },
        consensus: pConsensus,
      },
    });
    expect(pRecovered.unavailable).toEqual([]);
    expect(pRecovered.replay.ready).toEqual(['join']);

    const pJoin = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: pRecovered.ledger,
      nodeId: 'join',
      event,
      outputs: pRecovered.outputs,
      copyOutput: detachedCopy,
      handlers: { consensus: pConsensus },
    });
    if (pJoin.kind !== 'executed' || pJoin.outcome !== 'succeeded') {
      throw new Error('parallel recovered join did not succeed');
    }
    const pAfterJoinLedger: WorkflowCompletionLedger = {
      ...pRecovered.ledger,
      records: [...pRecovered.ledger.records, pJoin.record],
    };
    const pAfterJoinOutputs: Record<string, unknown> = {
      ...pRecovered.outputs,
      join: pJoin.output,
    };
    const pDecision = (pJoin.output as ReturnType<typeof evaluateWorkflowConsensus>).decision;
    const pFinish = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: pAfterJoinLedger,
      nodeId: 'finish',
      event,
      outputs: pAfterJoinOutputs,
      copyOutput: detachedCopy,
      finish: {
        decision: pDecision,
        requiredSpecialists: [],
        specialistOutputs: [],
      },
    });
    if (pFinish.kind !== 'executed' || pFinish.outcome !== 'succeeded') {
      throw new Error('parallel recovered finish did not succeed');
    }
    const pFinalLedger: WorkflowCompletionLedger = {
      ...pAfterJoinLedger,
      records: [...pAfterJoinLedger.records, pFinish.record],
    };
    const pFinalOutputs: Record<string, unknown> = {
      ...pAfterJoinOutputs,
      finish: pFinish.output,
    };

    assertParity(
      {
        outputs: detachedCopy(pFinalOutputs) as Record<string, unknown>,
        records: sortRecords(pFinalLedger),
        votesPassedToConsensus: pTracker.votesPassedToConsensus,
        dependencyKeysBySibling: pDependencyKeys,
        afterForkReplay: replaySummary(replayWorkflowGraph(document, digest, pRecovered.ledger)),
        afterJoinReplay: replaySummary(replayWorkflowGraph(document, digest, pAfterJoinLedger)),
        afterFinishReplay: replaySummary(replayWorkflowGraph(document, digest, pFinalLedger)),
        finishDecision: pDecision,
        finishOutput: detachedCopy(pFinish.output),
        siblingCallCounts: pSiblingCalls,
        consensusCallCount: pTracker.consensusCallCount,
      },
      parallelBaseline,
    );

    // Serial unavailable then recovered from detached persisted data
    const sTracker = {
      votesPassedToConsensus: [] as WorkflowConsensusVote[],
      consensusCallCount: 0,
    };
    const sSiblingCalls: Record<SiblingId, number> = { a: 0, b: 0, c: 0 };
    const sDependencyKeys: Record<string, string[]> = {};
    const sConsensus = makeConsensusRecorder(sTracker);
    const sStoreOne = createInMemoryStore(document, digest);

    const sPaused = await runWorkflowSerialReplay({
      selection,
      runId,
      document,
      contentDigest: digest,
      event,
      copyOutput: detachedCopy,
      store: sStoreOne.store,
      router: ({ preset, dependencies }) => {
        const id = preset as SiblingId;
        sSiblingCalls[id] += 1;
        sDependencyKeys[id] = Object.keys(dependencies).sort();
        return votePayload(id, votesByNode[id]);
      },
      handlers: {
        parallel_branch: () => 'fork',
        consensus: sConsensus,
      },
    });
    expect(sPaused.reason).toBe('paused_unavailable');
    expect(sPaused.dispatchedNodeIds).toEqual(['fork', 'a', 'b']);
    expect(sPaused.unavailableNodeIds).toEqual(['c']);
    expect(sTracker.consensusCallCount).toBe(0);
    expect(sPaused.replay.ready).toEqual(['c']);
    expect(sPaused.replay.ready).not.toContain('join');
    expect(sPaused.replay.ready).not.toContain('finish');

    const detachedSerialSeed = JSON.parse(
      JSON.stringify(sStoreOne.snapshot()),
    ) as PinnedNodeCompletionSnapshot;
    const sStoreTwo = createInMemoryStore(document, digest, detachedSerialSeed);

    const sRecoveredToJoin = await runWorkflowSerialReplay({
      selection,
      runId,
      document,
      contentDigest: digest,
      event,
      copyOutput: detachedCopy,
      store: sStoreTwo.store,
      router: ({ preset }) => {
        sSiblingCalls[preset as SiblingId] += 1;
        throw new Error(`completed sibling ${preset} must not re-run`);
      },
      handlers: {
        parallel_branch: () => {
          throw new Error('fork must not re-run');
        },
        shared_scanner: ({ dependencies }) => {
          sSiblingCalls.c += 1;
          sDependencyKeys.c = Object.keys(dependencies).sort();
          return votePayload('c', votesByNode.c);
        },
        consensus: sConsensus,
      },
    });
    expect(sRecoveredToJoin.reason).toBe('paused_unavailable');
    expect(sRecoveredToJoin.dispatchedNodeIds).toEqual(['c', 'join']);
    expect(sRecoveredToJoin.unavailableNodeIds).toEqual(['finish']);
    expect(sTracker.consensusCallCount).toBe(1);
    expect(sRecoveredToJoin.replay.ready).toEqual(['finish']);

    const sForkLedger: WorkflowCompletionLedger = {
      key: document.key,
      version: document.version,
      contentDigest: digest,
      records: sRecoveredToJoin.snapshot.ledger.ledger.records.filter(
        (record) => record.nodeId !== 'join',
      ),
    };
    const sDecision = (
      sRecoveredToJoin.snapshot.outputs.values.join as ReturnType<typeof evaluateWorkflowConsensus>
    ).decision;
    const sFinish = await runWorkflowSerialReplay({
      selection,
      runId,
      document,
      contentDigest: digest,
      event,
      copyOutput: detachedCopy,
      store: sStoreTwo.store,
      finish: {
        decision: sDecision,
        requiredSpecialists: [],
        specialistOutputs: [],
      },
    });
    expect(sFinish.reason).toBe('complete');
    expect(sFinish.dispatchedNodeIds).toEqual(['finish']);

    assertParity(
      {
        outputs: detachedCopy(sFinish.snapshot.outputs.values) as Record<string, unknown>,
        records: sortRecords(sFinish.snapshot.ledger.ledger),
        votesPassedToConsensus: sTracker.votesPassedToConsensus,
        dependencyKeysBySibling: sDependencyKeys,
        afterForkReplay: replaySummary(replayWorkflowGraph(document, digest, sForkLedger)),
        afterJoinReplay: replaySummary(
          replayWorkflowGraph(document, digest, sRecoveredToJoin.snapshot.ledger.ledger),
        ),
        afterFinishReplay: replaySummary(sFinish.replay),
        finishDecision: sDecision,
        finishOutput: detachedCopy(sFinish.snapshot.outputs.values.finish),
        siblingCallCounts: sSiblingCalls,
        consensusCallCount: sTracker.consensusCallCount,
      },
      parallelBaseline,
    );
  });

  it('prevents sibling material leakage across deferred completions in both paths', async () => {
    const privateMarkers: Record<SiblingId, string> = {
      a: 'secret-marker-a',
      b: 'secret-marker-b',
      c: 'secret-marker-c',
    };
    const checkIsolation = (id: SiblingId, dependencies: Readonly<Record<string, unknown>>) => {
      expect(Object.keys(dependencies)).toEqual(['fork']);
      const serializedDeps = JSON.stringify(dependencies);
      for (const other of siblingIds) {
        if (other !== id) {
          expect(serializedDeps).not.toContain(privateMarkers[other]);
        }
      }
    };

    const parallelGates = new Map<SiblingId, Deferred<unknown>>();
    const parallelPromise = dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: initialLedger(),
      nodeId: 'fork',
      event,
      outputs: initialOutputs(),
      copyOutput: detachedCopy,
      router: ({ preset, dependencies }) => {
        const id = preset as SiblingId;
        checkIsolation(id, dependencies);
        const gate = createDeferred<unknown>();
        parallelGates.set(id, gate);
        return gate.promise;
      },
      handlers: {
        parallel_branch: () => 'fork',
        shared_scanner: ({ dependencies }) => {
          checkIsolation('c', dependencies);
          const gate = createDeferred<unknown>();
          parallelGates.set('c', gate);
          return gate.promise;
        },
      },
    });
    await tick();
    for (const id of ['c', 'a', 'b'] as const) {
      parallelGates.get(id)!.resolve({
        ...votePayload(id, votesByNode[id]),
        privateNote: privateMarkers[id],
      });
      await tick();
    }
    const parallelResult = await parallelPromise;
    expect(parallelResult.replay.ready).toEqual(['join']);

    const store = createInMemoryStore(document, digest);
    const serialResult = await runWorkflowSerialReplay({
      selection,
      runId,
      document,
      contentDigest: digest,
      event,
      copyOutput: detachedCopy,
      store: store.store,
      router: ({ preset, dependencies }) => {
        const id = preset as SiblingId;
        checkIsolation(id, dependencies);
        return {
          ...votePayload(id, votesByNode[id]),
          privateNote: privateMarkers[id],
        };
      },
      handlers: {
        parallel_branch: () => 'fork',
        shared_scanner: ({ dependencies }) => {
          checkIsolation('c', dependencies);
          return {
            ...votePayload('c', votesByNode.c),
            privateNote: privateMarkers.c,
          };
        },
      },
    });
    expect(serialResult.reason).toBe('paused_unavailable');
    expect(serialResult.unavailableNodeIds).toEqual(['join']);
    expect(serialResult.snapshot.outputs.values).toEqual(parallelResult.outputs);
  });
});
