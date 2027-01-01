import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type AgentDecision,
  type Finding,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';
import type { PinnedNodeCompletionSnapshot } from '../src/resume-pinned-node.js';
import {
  commitWorkflowNodeCompletion,
  type WorkflowCompletionCommitPort,
  type WorkflowCompletionCommitRequest,
} from '../src/workflow-completion-commit.js';
import {
  dispatchWorkflowNode,
  type WorkflowNodeDispatchResult,
} from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-deep-v1.json', import.meta.url), 'utf8'),
  ),
);
const tenantId = '11111111-1111-4111-8111-111111111111';
const versionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'deep-checkpoint-ack-recovery-1';
const head = 'a'.repeat(40);
const contentDigest = 'b'.repeat(64);
const selection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: document.key,
  expectedDigest: contentDigest,
};
const NODE_ORDER = ['start', 'route', 'deep', 'verifier', 'reconcile', 'finish'] as const;
type DeepNodeId = (typeof NODE_ORDER)[number];

const supportedFinding: Finding = {
  id: 'missing-check',
  fingerprint: 'fixture-fingerprint',
  agentId: 'fixture-deep-reviewer',
  title: 'Missing check',
  body: 'The synthetic change removes a required check.',
  severity: 'high',
  evidenceLevel: 'static_tool',
  confidence: 0.9,
  file: 'src/example.ts',
  line: 1,
  status: 'open',
  headSha: head,
};

const fixtures = [
  { name: 'clean', head, diff: '+ safe change', findings: [] as Finding[] },
  { name: 'supported', head, diff: '- required check', findings: [supportedFinding] },
] as const;
type DeepFixture = (typeof fixtures)[number];

type FaultMode =
  'commit_then_throw' | 'commit_then_unknown' | 'drop_and_unknown' | 'drop_and_throw';

interface CommitCallRecord {
  nodeId: string;
  expectedRecordCount: number;
  nextRecordCount: number;
  stored: boolean;
  outcome: 'committed' | 'conflict' | 'acknowledgement_unknown' | 'threw';
}

const detach = <T>(value: T): T => deserialize(serialize(value)) as T;

function verifyDiff(input: { head: string; diff: string }) {
  return {
    head: input.head,
    supported: input.diff.split(/\r?\n/).includes('- required check') ? ['missing-check'] : [],
  };
}

function emptyLedger(): WorkflowCompletionLedger {
  return {
    key: document.key,
    version: document.version,
    contentDigest,
    records: [],
  };
}

function createCheckpointStore(faults: Partial<Record<DeepNodeId, FaultMode>> = {}) {
  const pendingFaults = new Map<string, FaultMode>(Object.entries(faults));
  let storedLedger: WorkflowCompletionLedger = emptyLedger();
  let storedOutputs: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const commitCalls: CommitCallRecord[] = [];

  const readAuthoritativeSnapshot = (): PinnedNodeCompletionSnapshot => ({
    ledger: {
      tenantId,
      runId,
      versionId,
      ledger: detach(storedLedger),
    },
    outputs: {
      tenantId,
      runId,
      versionId,
      values: detach(storedOutputs),
    },
  });

  const port: WorkflowCompletionCommitPort = {
    async compareAndCommit(request: WorkflowCompletionCommitRequest) {
      const targetNodeId = request.ledger.records.at(-1)?.nodeId ?? 'unknown';
      const expectedRecordCount = request.expectedLedger.records.length;
      const nextRecordCount = request.ledger.records.length;
      if (
        request.tenantId !== tenantId ||
        request.runId !== runId ||
        request.versionId !== versionId ||
        JSON.stringify(request.expectedLedger) !== JSON.stringify(storedLedger)
      ) {
        commitCalls.push({
          nodeId: targetNodeId,
          expectedRecordCount,
          nextRecordCount,
          stored: false,
          outcome: 'conflict',
        });
        return 'conflict';
      }

      const fault = pendingFaults.get(targetNodeId);
      if (fault) {
        pendingFaults.delete(targetNodeId);
      }

      if (fault === 'drop_and_unknown') {
        commitCalls.push({
          nodeId: targetNodeId,
          expectedRecordCount,
          nextRecordCount,
          stored: false,
          outcome: 'acknowledgement_unknown',
        });
        return 'acknowledgement_unknown';
      }
      if (fault === 'drop_and_throw') {
        commitCalls.push({
          nodeId: targetNodeId,
          expectedRecordCount,
          nextRecordCount,
          stored: false,
          outcome: 'threw',
        });
        throw new Error(`unknown ack without store for ${targetNodeId}`);
      }

      storedLedger = detach(request.ledger);
      storedOutputs = detach(request.outputs as Record<string, unknown>);

      if (fault === 'commit_then_throw') {
        commitCalls.push({
          nodeId: targetNodeId,
          expectedRecordCount,
          nextRecordCount,
          stored: true,
          outcome: 'threw',
        });
        throw new Error(`lost ack after store for ${targetNodeId}`);
      }
      if (fault === 'commit_then_unknown') {
        commitCalls.push({
          nodeId: targetNodeId,
          expectedRecordCount,
          nextRecordCount,
          stored: true,
          outcome: 'acknowledgement_unknown',
        });
        return 'acknowledgement_unknown';
      }

      commitCalls.push({
        nodeId: targetNodeId,
        expectedRecordCount,
        nextRecordCount,
        stored: true,
        outcome: 'committed',
      });
      return 'committed';
    },
  };

  return { port, readAuthoritativeSnapshot, commitCalls };
}

function createDeepHandlers(fixture: DeepFixture) {
  const router = vi.fn(({ preset }: { preset: string }) => {
    expect(preset).toBe('fixture-deep');
    return { head: fixture.head };
  });
  const scan = vi.fn();
  const verify = vi.fn(verifyDiff);
  const review = vi.fn(
    ({
      agent,
      manifestVersion,
      head: actualHead,
    }: {
      agent: string;
      manifestVersion: string;
      head: string;
    }) => {
      expect(actualHead).toBe(fixture.head);
      if (agent === 'fixture-deep-reviewer') {
        return { agent, manifestVersion, head: actualHead, findings: fixture.findings };
      }
      expect(agent).toBe('fixture-verifier');
      return { agent, manifestVersion, ...verify({ head: fixture.head, diff: fixture.diff }) };
    },
  );
  const reconcile = vi.fn(
    ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => {
      const deep = dependencies.deep as { head: string; findings: Finding[] };
      const verifier = dependencies.verifier as { head: string; supported: string[] };
      expect(deep.head).toBe(fixture.head);
      expect(verifier.head).toBe(fixture.head);
      expect(verifier.supported).toEqual(deep.findings.map((item) => item.id));
      return {
        head: fixture.head,
        findings: deep.findings,
        decision: computeAgentDecision({
          findings: deep.findings,
          votes: verifier.supported.map((findingId) => ({
            agentId: 'fixture-verifier',
            findingId,
            vote: 'agree',
          })),
        }),
      };
    },
  );
  const finish = vi.fn(
    ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
      dependencies.reconcile,
  );
  const specialists = createScannerSpecialistHandlers({
    head: fixture.head,
    inventory: {
      scanners: [],
      agents: [
        { key: 'fixture-deep-reviewer', manifestVersion: '1.0.0' },
        { key: 'fixture-verifier', manifestVersion: '1.0.0' },
      ],
    },
    scan,
    review,
  });

  return {
    router,
    scan,
    verify,
    review,
    reconcile,
    finish,
    handlers: { ...specialists, consensus: reconcile, finish },
  };
}

function dispatchNode(
  snapshot: PinnedNodeCompletionSnapshot,
  nodeId: string,
  runtime: ReturnType<typeof createDeepHandlers>,
): Promise<WorkflowNodeDispatchResult> {
  return dispatchWorkflowNode({
    document,
    contentDigest,
    ledger: snapshot.ledger.ledger,
    nodeId,
    event: { type: 'pull_request', admitted: true },
    outputs: snapshot.outputs.values,
    copyOutput: detach,
    router: runtime.router,
    handlers: runtime.handlers,
  });
}

function commitNode(
  snapshot: PinnedNodeCompletionSnapshot,
  result: WorkflowNodeDispatchResult,
  port: WorkflowCompletionCommitPort,
) {
  return commitWorkflowNodeCompletion({
    selection,
    runId,
    document,
    contentDigest,
    snapshot,
    result,
    copyOutput: detach,
    port,
  });
}

function summarizeRun(
  snapshot: PinnedNodeCompletionSnapshot,
  runtime: ReturnType<typeof createDeepHandlers>,
  finishPrerequisites: readonly WorkflowCompletionLedger['records'][number][],
) {
  const finishOutput = snapshot.outputs.values.finish as {
    head: string;
    findings: Finding[];
    decision: AgentDecision;
  };
  return {
    order: snapshot.ledger.ledger.records.map((record) => record.nodeId),
    handlerCounts: {
      router: runtime.router.mock.calls.length,
      scan: runtime.scan.mock.calls.length,
      review: runtime.review.mock.calls.length,
      verify: runtime.verify.mock.calls.length,
      reconcile: runtime.reconcile.mock.calls.length,
      finish: runtime.finish.mock.calls.length,
    },
    pinnedVersions: {
      documentKey: document.key,
      documentVersion: document.version,
      contentDigest,
      selectionDigest: selection.expectedDigest,
      agents: runtime.review.mock.calls.map(([input]) => [input.agent, input.manifestVersion]),
    },
    policyDecision: finishOutput.decision,
    finishPrerequisites: {
      recordsBeforeFinish: finishPrerequisites,
      outputKeys: Object.keys(snapshot.outputs.values).sort(),
      finalOutput: finishOutput,
    },
  };
}

async function runUninterrupted(fixture: DeepFixture) {
  const store = createCheckpointStore();
  const runtime = createDeepHandlers(fixture);
  let snapshot = store.readAuthoritativeSnapshot();
  let finishPrerequisites: WorkflowCompletionLedger['records'] = [];

  for (const nodeId of NODE_ORDER) {
    if (nodeId === 'finish') {
      finishPrerequisites = detach(snapshot.ledger.ledger.records);
    }
    const dispatched = await dispatchNode(snapshot, nodeId, runtime);
    expect(dispatched).toMatchObject({
      kind: 'executed',
      record: { nodeId, status: 'succeeded' },
      outcome: 'succeeded',
    });
    const committed = await commitNode(snapshot, dispatched, store.port);
    expect(committed.kind).toBe('committed');
    if (committed.kind !== 'committed') throw new Error(`expected commit for ${nodeId}`);
    snapshot = {
      ledger: { tenantId, runId, versionId, ledger: committed.ledger },
      outputs: { tenantId, runId, versionId, values: committed.outputs },
    };
  }

  return {
    store,
    snapshot,
    summary: summarizeRun(snapshot, runtime, finishPrerequisites),
  };
}

describe('Deep checkpoint acknowledgement recovery', () => {
  it.each(fixtures)(
    'runs uninterrupted $name baseline through dispatcher and compareAndCommit',
    async (fixture) => {
      const baseline = await runUninterrupted(fixture);
      expect(baseline.summary.order).toEqual([...NODE_ORDER]);
      expect(baseline.summary.handlerCounts).toEqual({
        router: 1,
        scan: 0,
        review: 2,
        verify: 1,
        reconcile: 1,
        finish: 1,
      });
      expect(baseline.summary.pinnedVersions.agents).toEqual([
        ['fixture-deep-reviewer', '1.0.0'],
        ['fixture-verifier', '1.0.0'],
      ]);
      expect(baseline.summary.policyDecision).toMatchObject({
        outcome: fixture.findings.length ? 'blocking' : 'non_blocking',
        voteSummary: { agree: fixture.findings.length },
      });
      expect(baseline.summary.finishPrerequisites.recordsBeforeFinish).toEqual([
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'route', status: 'succeeded' },
        { nodeId: 'deep', status: 'succeeded' },
        { nodeId: 'verifier', status: 'succeeded' },
        { nodeId: 'reconcile', status: 'succeeded' },
      ]);
      expect(baseline.store.commitCalls).toHaveLength(6);
      expect(
        baseline.store.commitCalls.every((call) => call.stored && call.outcome === 'committed'),
      ).toBe(true);
    },
  );

  it.each(
    fixtures.flatMap((fixture) => [
      {
        fixture,
        faultNode: 'verifier' as const,
        faultMode: 'commit_then_throw' as const,
      },
      {
        fixture,
        faultNode: 'reconcile' as const,
        faultMode: 'commit_then_unknown' as const,
      },
    ]),
  )(
    'reconstructs from authoritative state after stored $faultNode checkpoint loses ack ($fixture.name)',
    async ({ fixture, faultNode, faultMode }) => {
      const baseline = await runUninterrupted(fixture);
      const store = createCheckpointStore({ [faultNode]: faultMode });
      const runtime = createDeepHandlers(fixture);
      let snapshot = store.readAuthoritativeSnapshot();
      let finishPrerequisites: WorkflowCompletionLedger['records'] = [];

      for (const nodeId of NODE_ORDER) {
        if (nodeId === 'finish') {
          finishPrerequisites = detach(snapshot.ledger.ledger.records);
        }
        const dispatched = await dispatchNode(snapshot, nodeId, runtime);
        expect(dispatched).toMatchObject({
          kind: 'executed',
          record: { nodeId, status: 'succeeded' },
          outcome: 'succeeded',
        });
        const committed = await commitNode(snapshot, dispatched, store.port);

        if (nodeId === faultNode) {
          expect(committed).toEqual({ kind: 'acknowledgement_unknown' });
          // Caller's stale snapshot does not reflect the stored checkpoint yet.
          expect(
            replayWorkflowGraph(document, contentDigest, snapshot.ledger.ledger).ready,
          ).toContain(faultNode);
          expect(Object.hasOwn(snapshot.outputs.values, faultNode)).toBe(false);

          // The port stored a detached copy once and did not retry.
          const faultCalls = store.commitCalls.filter((call) => call.nodeId === faultNode);
          expect(faultCalls).toHaveLength(1);
          expect(faultCalls[0]?.stored).toBe(true);

          // Reconstruct strictly from the authoritative ledger and outputs before resuming.
          const reconstructed = store.readAuthoritativeSnapshot();
          expect(reconstructed.ledger.ledger).not.toBe(snapshot.ledger.ledger);
          expect(reconstructed.outputs.values).not.toBe(snapshot.outputs.values);
          expect(
            replayWorkflowGraph(document, contentDigest, reconstructed.ledger.ledger).completed,
          ).toContain(faultNode);
          expect(Object.hasOwn(reconstructed.outputs.values, faultNode)).toBe(true);

          // Replaying the committed node against reconstructed state produces no handler or write.
          const replayDispatch = await dispatchNode(reconstructed, faultNode, runtime);
          expect(replayDispatch).toEqual({ kind: 'already_completed', nodeId: faultNode });
          const replayCommit = await commitNode(reconstructed, replayDispatch, store.port);
          expect(replayCommit).toEqual({ kind: 'not_committed', reason: 'already_completed' });
          expect(store.commitCalls.filter((call) => call.nodeId === faultNode)).toHaveLength(1);

          snapshot = reconstructed;
          continue;
        }

        expect(committed.kind).toBe('committed');
        if (committed.kind !== 'committed') throw new Error(`expected commit for ${nodeId}`);
        snapshot = {
          ledger: { tenantId, runId, versionId, ledger: committed.ledger },
          outputs: { tenantId, runId, versionId, values: committed.outputs },
        };
      }

      const recovered = summarizeRun(snapshot, runtime, finishPrerequisites);
      expect(recovered).toEqual(baseline.summary);
      expect(store.commitCalls).toHaveLength(6);
      expect(store.commitCalls.filter((call) => call.stored)).toHaveLength(6);
    },
  );

  it.each([
    {
      faultNode: 'verifier' as const,
      successorNode: 'reconcile' as const,
      faultMode: 'drop_and_unknown' as const,
    },
    {
      faultNode: 'reconcile' as const,
      successorNode: 'finish' as const,
      faultMode: 'drop_and_throw' as const,
    },
  ])(
    'prevents treating unconfirmed $faultNode as completed predecessor when port stored nothing',
    async ({ faultNode, successorNode, faultMode }) => {
      const fixture = fixtures[1];
      const baseline = await runUninterrupted(fixture);
      const store = createCheckpointStore({ [faultNode]: faultMode });
      const runtime = createDeepHandlers(fixture);
      let snapshot = store.readAuthoritativeSnapshot();

      const faultIndex = NODE_ORDER.indexOf(faultNode);
      for (const nodeId of NODE_ORDER.slice(0, faultIndex)) {
        const dispatched = await dispatchNode(snapshot, nodeId, runtime);
        const committed = await commitNode(snapshot, dispatched, store.port);
        expect(committed.kind).toBe('committed');
        if (committed.kind !== 'committed') throw new Error(`expected commit for ${nodeId}`);
        snapshot = {
          ledger: { tenantId, runId, versionId, ledger: committed.ledger },
          outputs: { tenantId, runId, versionId, values: committed.outputs },
        };
      }

      const unconfirmedDispatch = await dispatchNode(snapshot, faultNode, runtime);
      expect(unconfirmedDispatch).toMatchObject({
        kind: 'executed',
        record: { nodeId: faultNode, status: 'succeeded' },
        outcome: 'succeeded',
      });
      if (unconfirmedDispatch.kind !== 'executed' || unconfirmedDispatch.outcome !== 'succeeded') {
        throw new Error(`expected unconfirmed execution for ${faultNode}`);
      }
      const unconfirmedCommit = await commitNode(snapshot, unconfirmedDispatch, store.port);
      expect(unconfirmedCommit).toEqual({ kind: 'acknowledgement_unknown' });
      expect(store.commitCalls.filter((call) => call.nodeId === faultNode)).toEqual([
        {
          nodeId: faultNode,
          expectedRecordCount: faultIndex,
          nextRecordCount: faultIndex + 1,
          stored: false,
          outcome: faultMode === 'drop_and_unknown' ? 'acknowledgement_unknown' : 'threw',
        },
      ]);

      // Reconstruct from authoritative state: the unconfirmed node is not committed and has no output.
      const authoritative = store.readAuthoritativeSnapshot();
      const replay = replayWorkflowGraph(document, contentDigest, authoritative.ledger.ledger);
      expect(replay.ready).toContain(faultNode);
      expect(replay.completed).not.toContain(faultNode);
      expect(Object.hasOwn(authoritative.outputs.values, faultNode)).toBe(false);

      const successorCallsBefore =
        successorNode === 'reconcile'
          ? runtime.reconcile.mock.calls.length
          : runtime.finish.mock.calls.length;
      const commitCountBefore = store.commitCalls.length;

      // Successor cannot run from authoritative state.
      await expect(dispatchNode(authoritative, successorNode, runtime)).rejects.toThrow(
        'Workflow node is not ready',
      );

      // Even if a caller attaches the unconfirmed output without the committed ledger record,
      // the successor still cannot run or commit.
      const optimisticSnapshot: PinnedNodeCompletionSnapshot = {
        ledger: detach(authoritative.ledger),
        outputs: {
          ...authoritative.outputs,
          values: {
            ...detach(authoritative.outputs.values),
            [faultNode]: detach(unconfirmedDispatch.output),
          },
        },
      };
      await expect(dispatchNode(optimisticSnapshot, successorNode, runtime)).rejects.toThrow(
        'Workflow node is not ready',
      );
      await expect(
        commitNode(
          authoritative,
          {
            kind: 'executed',
            record: { nodeId: successorNode, status: 'succeeded' },
            outcome: 'succeeded',
            output: { forged: true },
          },
          store.port,
        ),
      ).rejects.toThrow('Completion result is stale or not ready');

      expect(
        successorNode === 'reconcile'
          ? runtime.reconcile.mock.calls.length
          : runtime.finish.mock.calls.length,
      ).toBe(successorCallsBefore);
      expect(store.commitCalls).toHaveLength(commitCountBefore);

      // Controlled retry from authoritative state commits the missing node and completes cleanly.
      snapshot = authoritative;
      let finishPrerequisites: WorkflowCompletionLedger['records'] = [];
      for (const nodeId of NODE_ORDER.slice(faultIndex)) {
        if (nodeId === 'finish') {
          finishPrerequisites = detach(snapshot.ledger.ledger.records);
        }
        const dispatched = await dispatchNode(snapshot, nodeId, runtime);
        const committed = await commitNode(snapshot, dispatched, store.port);
        expect(committed.kind).toBe('committed');
        if (committed.kind !== 'committed') throw new Error(`expected commit for ${nodeId}`);
        snapshot = {
          ledger: { tenantId, runId, versionId, ledger: committed.ledger },
          outputs: { tenantId, runId, versionId, values: committed.outputs },
        };
      }

      const retried = summarizeRun(snapshot, runtime, finishPrerequisites);
      expect(retried.order).toEqual(baseline.summary.order);
      expect(retried.pinnedVersions).toEqual(
        faultNode === 'verifier'
          ? {
              ...baseline.summary.pinnedVersions,
              agents: [
                ['fixture-deep-reviewer', '1.0.0'],
                ['fixture-verifier', '1.0.0'],
                ['fixture-verifier', '1.0.0'],
              ],
            }
          : baseline.summary.pinnedVersions,
      );
      expect(retried.policyDecision).toEqual(baseline.summary.policyDecision);
      expect(retried.finishPrerequisites).toEqual(baseline.summary.finishPrerequisites);
      expect(retried.handlerCounts).toEqual(
        faultNode === 'verifier'
          ? { ...baseline.summary.handlerCounts, review: 3, verify: 2 }
          : { ...baseline.summary.handlerCounts, reconcile: 2 },
      );
      expect(store.commitCalls).toHaveLength(7);
      expect(store.commitCalls.filter((call) => call.stored)).toHaveLength(6);
    },
  );

  it('keeps stored authoritative checkpoints detached from caller mutations', async () => {
    const store = createCheckpointStore();
    const runtime = createDeepHandlers(fixtures[1]);
    let snapshot = store.readAuthoritativeSnapshot();

    for (const nodeId of ['start', 'route', 'deep'] as const) {
      const dispatched = await dispatchNode(snapshot, nodeId, runtime);
      const committed = await commitNode(snapshot, dispatched, store.port);
      expect(committed.kind).toBe('committed');
      if (committed.kind !== 'committed') throw new Error(`expected commit for ${nodeId}`);
      snapshot = {
        ledger: { tenantId, runId, versionId, ledger: committed.ledger },
        outputs: { tenantId, runId, versionId, values: committed.outputs },
      };
    }

    const callerDeep = snapshot.outputs.values.deep as { findings: Finding[] };
    callerDeep.findings.push({ ...supportedFinding, id: 'caller-mutation' });
    (snapshot.ledger.ledger.records as WorkflowCompletionLedger['records'][number][]).push({
      nodeId: 'verifier',
      status: 'succeeded',
    });

    const authoritative = store.readAuthoritativeSnapshot();
    const storedDeep = authoritative.outputs.values.deep as { findings: Finding[] };
    expect(storedDeep.findings.map((item) => item.id)).toEqual(['missing-check']);
    expect(authoritative.ledger.ledger.records.map((item) => item.nodeId)).toEqual([
      'start',
      'route',
      'deep',
    ]);
  });
});
