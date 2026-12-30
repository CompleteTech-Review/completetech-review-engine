import { describe, expect, it, vi } from 'vitest';
import {
  evaluateWorkflowConsensus,
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowConsensusVote,
} from '@ctr/core';
import { dispatchWorkflowBranch } from '../src/branch-dispatch.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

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
const roster = ['a', 'b', 'c'].map((id) => ({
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
    ...['a', 'b'].map((id) => ({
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
const digest = 'b'.repeat(64);
const success = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });
const event = { type: 'pull_request' as const, admitted: true as const };
const voteOutput = (predecessorId: string, vote: WorkflowConsensusVote['vote']) => ({
  predecessorId,
  agentId: `agent-${predecessorId}`,
  findingId: finding.id,
  vote,
});
const initialLedger = (): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records: [success('start')],
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function callbacks(
  votes: Record<string, WorkflowConsensusVote['vote']>,
  counts: { child: (id: string) => unknown; consensus: () => unknown },
) {
  const output = (id: string) => ({
    status: 'completed',
    ...voteOutput(id, votes[id]!),
  });
  return {
    router: vi.fn(({ preset }: { preset: string }) => {
      counts.child(preset);
      return output(preset);
    }),
    handlers: {
      shared_scanner: vi.fn(() => {
        counts.child('c');
        return output('c');
      }),
      consensus: vi.fn(({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => {
        counts.consensus();
        const votesFromOutputs = ['a', 'b', 'c'].map((id) => {
          const child = dependencies[id] as WorkflowConsensusVote;
          return {
            predecessorId: id,
            agentId: child.agentId,
            findingId: child.findingId,
            vote: child.vote,
          };
        });
        return evaluateWorkflowConsensus({
          node: document.nodes.find((node) => node.id === 'join') as Extract<
            (typeof document.nodes)[number],
            { type: 'consensus' }
          >,
          roster,
          finding,
          votes: votesFromOutputs,
        });
      }),
    },
  };
}

describe('parallel branch through consensus and finish', () => {
  it('keeps a reproduced blocker through dissent, completion order changes, recovery and failure', async () => {
    const run = async (
      order: string[],
      voteChoices: Record<string, WorkflowConsensusVote['vote']>,
      unavailable = false,
    ) => {
      const counts = { child: vi.fn(), consensus: vi.fn() };
      const handlers = callbacks(voteChoices, counts);
      const gates = new Map<string, { resolve: (value: unknown) => void }>();
      const delayedTool = vi.fn(() => {
        counts.child('c');
        return new Promise<unknown>((resolve) => {
          gates.set('c', { resolve });
        });
      });
      const delayedRouter = vi.fn(
        ({ preset }: { preset: string }) =>
          new Promise<unknown>((resolve) => {
            gates.set(preset, { resolve });
          }),
      );
      const initial = dispatchWorkflowBranch({
        document,
        contentDigest: digest,
        ledger: initialLedger(),
        nodeId: 'fork',
        event,
        outputs: { start: { type: 'pull_request', admitted: true } },
        copyOutput: structuredClone,
        router: delayedRouter,
        handlers: {
          ...handlers.handlers,
          parallel_branch: () => 'fork',
          ...(!unavailable ? { shared_scanner: delayedTool } : {}),
        },
      });
      await tick();
      expect([...gates.keys()].sort()).toEqual(['a', 'b', 'c']);
      for (const id of order) {
        gates.get(id)!.resolve({
          status: 'completed',
          ...voteOutput(id, voteChoices[id]!),
        });
        await tick();
      }
      const result = await initial;
      return { result, counts, handlers, delayedRouter, delayedTool };
    };

    const finishedOutputs: unknown[] = [];
    for (const order of [
      ['a', 'b', 'c'],
      ['c', 'b', 'a'],
    ]) {
      const state = await run(order, { a: 'agree', b: 'disagree', c: 'agree' });
      expect(replayWorkflowGraph(document, digest, state.result.ledger).ready).toContain('join');
      const consensus = await dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: state.result.ledger,
        nodeId: 'join',
        event,
        outputs: state.result.outputs,
        copyOutput: structuredClone,
        handlers: { consensus: state.handlers.handlers.consensus },
      });
      expect(consensus).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (consensus.kind !== 'executed' || consensus.outcome !== 'succeeded')
        throw new Error('consensus did not run');
      expect(consensus.output).toMatchObject({
        outcome: 'unresolved',
        reproducedBlocker: true,
        decision: { outcome: 'blocking', blocking: true },
      });
      const completedLedger = {
        ...state.result.ledger,
        records: [...state.result.ledger.records, consensus.record],
      };
      const completedOutputs = { ...state.result.outputs, join: consensus.output };
      expect(replayWorkflowGraph(document, digest, completedLedger).ready).toContain('finish');
      const finish = await dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: completedLedger,
        nodeId: 'finish',
        event,
        outputs: completedOutputs,
        copyOutput: structuredClone,
        finish: {
          decision: (consensus.output as ReturnType<typeof evaluateWorkflowConsensus>).decision,
          requiredSpecialists: [],
          specialistOutputs: [],
        },
      });
      expect(finish).toMatchObject({
        kind: 'executed',
        outcome: 'succeeded',
        output: { state: 'changes_requested' },
      });
      finishedOutputs.push(finish);
      expect(state.counts.consensus).toHaveBeenCalledTimes(1);
      expect(state.delayedRouter).toHaveBeenCalledTimes(2);
      expect(state.delayedTool).toHaveBeenCalledTimes(1);
    }
    expect(finishedOutputs[0]).toEqual(finishedOutputs[1]);

    const unavailableCounts = { child: vi.fn(), consensus: vi.fn() };
    const unavailableCallbacks = callbacks(
      { a: 'agree', b: 'agree', c: 'agree' },
      unavailableCounts,
    );
    const partial = await dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: initialLedger(),
      nodeId: 'fork',
      event,
      outputs: { start: { type: 'pull_request', admitted: true } },
      copyOutput: structuredClone,
      router: ({ preset }: { preset: string }) => ({
        status: 'completed',
        ...voteOutput(preset, 'agree'),
      }),
      handlers: {
        parallel_branch: () => 'fork',
        consensus: unavailableCallbacks.handlers.consensus,
      },
    });
    expect(partial.unavailable).toEqual(['c']);
    expect(unavailableCounts.consensus).not.toHaveBeenCalled();
    expect(replayWorkflowGraph(document, digest, partial.ledger).ready).toContain('c');
    expect(replayWorkflowGraph(document, digest, partial.ledger).ready).not.toContain('finish');
    const restored = await dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: partial.ledger,
      nodeId: 'fork',
      event,
      outputs: partial.outputs,
      copyOutput: structuredClone,
      router: ({ preset }: { preset: string }) => ({
        status: 'completed',
        ...voteOutput(preset, 'agree'),
      }),
      handlers: { ...unavailableCallbacks.handlers, parallel_branch: () => 'fork' },
    });
    expect(restored.ledger.records.filter(({ nodeId }) => nodeId === 'a')).toHaveLength(1);
    expect(replayWorkflowGraph(document, digest, restored.ledger).ready).toContain('join');
    const restoredConsensus = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: restored.ledger,
      nodeId: 'join',
      event,
      outputs: restored.outputs,
      copyOutput: structuredClone,
      handlers: { consensus: unavailableCallbacks.handlers.consensus },
    });
    expect(restoredConsensus).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    expect(unavailableCounts.consensus).toHaveBeenCalledTimes(1);

    const failedCounts = { child: vi.fn(), consensus: vi.fn() };
    const failedCallbacks = callbacks({ a: 'agree', b: 'agree', c: 'agree' }, failedCounts);
    const failed = await dispatchWorkflowBranch({
      document,
      contentDigest: digest,
      ledger: initialLedger(),
      nodeId: 'fork',
      event,
      outputs: { start: { type: 'pull_request', admitted: true } },
      copyOutput: structuredClone,
      router: ({ preset }: { preset: string }) => ({
        status: 'completed',
        ...voteOutput(preset, 'agree'),
      }),
      handlers: {
        ...failedCallbacks.handlers,
        parallel_branch: () => 'fork',
        shared_scanner: vi.fn(() => {
          throw new Error('failed');
        }),
      },
    });
    expect(failed.ledger.records).toContainEqual({ nodeId: 'c', status: 'failed' });
    expect(failedCallbacks.handlers.consensus).not.toHaveBeenCalled();
    expect(replayWorkflowGraph(document, digest, failed.ledger).prevented).toEqual(
      expect.arrayContaining(['join', 'finish']),
    );
    expect(replayWorkflowGraph(document, digest, failed.ledger).ready).not.toContain('finish');

    const nonblocking = evaluateWorkflowConsensus({
      node: document.nodes.find((node) => node.id === 'join') as Extract<
        (typeof document.nodes)[number],
        { type: 'consensus' }
      >,
      roster,
      finding: { ...finding, status: 'resolved' },
      votes: ['a', 'b', 'c'].map((id) => voteOutput(id, 'agree')),
    });
    expect(nonblocking.decision).toMatchObject({ outcome: 'non_blocking', blocking: false });
  });
});
