import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  FindingSchema,
  mapWorkflowStateToCheck,
  WorkflowDocumentSchema,
  type Finding,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { dispatchWorkflowBranch } from '../src/branch-dispatch.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
const specialists = [
  { nodeId: 'specialist-a', agent: 'specialist-a', manifestVersion: '1.2.0' },
  { nodeId: 'specialist-b', agent: 'specialist-b', manifestVersion: '4.0.1' },
] as const;
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'dispatch-finish-recovery-parity',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fan-out', type: 'parallel_branch', dependsOn: ['start'], config: { maxConcurrency: 2 } },
    ...specialists.map(({ nodeId, agent, manifestVersion }) => ({
      id: nodeId,
      type: 'specialist_agent' as const,
      dependsOn: ['fan-out'],
      config: { agent, manifestVersion, timeoutMs: 500, maxCostMicrousd: 10 },
    })),
    {
      id: 'finish',
      type: 'finish',
      dependsOn: specialists.map(({ nodeId }) => nodeId),
      config: {},
    },
  ],
});

type Result = { agent: string; manifestVersion: string; head: string; findings: Finding[] };
const copy = (value: unknown) => structuredClone(value);
const ledger = (records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records,
});

function result(agent: string, manifestVersion: string, severity: Finding['severity']): Result {
  const id = `finding-${agent}`;
  return {
    agent,
    manifestVersion,
    head,
    findings: [
      FindingSchema.parse({
        id,
        fingerprint: `fingerprint-${id}`,
        agentId: agent,
        title: `Synthetic ${severity} finding`,
        body: 'Synthetic shared-finish recovery evidence.',
        severity,
        evidenceLevel: agent === 'specialist-a' ? 'static_tool' : 'test_reproduced',
        confidence: 0.94,
        file: `src/${agent}.ts`,
        line: 17,
        status: 'open',
        headSha: head,
      }),
    ],
  };
}

function finishOutput(outputs: readonly Result[]) {
  const findings = outputs
    .flatMap(({ findings: items }) => items)
    .map((finding) => FindingSchema.parse(finding))
    .sort((a, b) => a.id.localeCompare(b.id));
  const decision = computeAgentDecision({ findings });
  const state = decision.outcome === 'blocking' ? 'changes_requested' : 'approved_with_notes';
  return {
    findings,
    head: outputs.map(({ head: sha }) => sha).sort()[0],
    decision,
    dryRunConclusion: mapWorkflowStateToCheck({ state }).checkConclusion,
  };
}

function handlers(review: Parameters<typeof createScannerSpecialistHandlers>[0]['review']) {
  return {
    ...createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [],
        agents: specialists.map(({ agent, manifestVersion }) => ({ key: agent, manifestVersion })),
      },
      scan: vi.fn(),
      review,
    }),
    parallel_branch: () => 'fan-out',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('dispatch shared-finish recovery parity', () => {
  it.each([
    { label: 'advisory', severity: 'low' as const, outcome: 'non_blocking', conclusion: 'success' },
    { label: 'blocking', severity: 'blocker' as const, outcome: 'blocking', conclusion: 'failure' },
  ])(
    'recovers serialized sibling outputs before $label finish',
    async ({ severity, outcome, conclusion }) => {
      const pinned = [
        result('specialist-a', '1.2.0', severity),
        result('specialist-b', '4.0.1', severity),
      ];
      const calls = [vi.fn(async () => pinned[0]!), vi.fn(async () => pinned[1]!)];
      const direct = finishOutput(pinned);
      const pendingA = deferred<Result>();
      const completionOrder: string[] = [];
      const review = vi.fn(({ agent }: { agent: string }) =>
        agent === 'specialist-a'
          ? pendingA.promise.then((value) => {
              completionOrder.push(agent);
              return value;
            })
          : calls[1]!().then((value) => {
              completionOrder.push(agent);
              return value;
            }),
      );
      const start = {
        ledger: ledger([{ nodeId: 'start', status: 'succeeded' }]),
        outputs: { start: { type: 'pull_request', admitted: true } },
      };
      const runningBranch = dispatchWorkflowBranch({
        document,
        contentDigest: digest,
        ledger: start.ledger,
        nodeId: 'fan-out',
        event,
        outputs: start.outputs,
        copyOutput: copy,
        handlers: handlers(review),
      });
      await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(2));
      pendingA.resolve(await calls[0]!());
      const branch = await runningBranch;
      expect(branch.replay.ready).toContain('finish');
      expect(branch.ledger.records).toEqual(
        expect.arrayContaining([
          { nodeId: 'specialist-a', status: 'succeeded' },
          { nodeId: 'specialist-b', status: 'succeeded' },
        ]),
      );
      expect(review.mock.calls.map(([input]) => input.agent)).toEqual([
        'specialist-a',
        'specialist-b',
      ]);
      expect(completionOrder).toEqual(['specialist-b', 'specialist-a']);
      expect(calls.map((call) => call.mock.calls.length)).toEqual([1, 1]);

      const persisted = JSON.parse(
        JSON.stringify({ ledger: branch.ledger, outputs: branch.outputs }),
      ) as {
        ledger: WorkflowCompletionLedger;
        outputs: Record<string, unknown>;
      };
      const finishHandler = vi.fn(
        ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
          finishOutput(specialists.map(({ nodeId }) => dependencies[nodeId] as Result)),
      );
      const finish = await dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: persisted.ledger,
        nodeId: 'finish',
        event,
        outputs: persisted.outputs,
        copyOutput: copy,
        handlers: { finish: finishHandler },
      });
      expect(finish).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (finish.kind !== 'executed' || finish.outcome !== 'succeeded')
        throw new Error('shared finish did not execute');
      expect(finish.output).toEqual(direct);
      expect(finish.output).toMatchObject({ decision: { outcome }, dryRunConclusion: conclusion });
      expect(
        (finish.output as ReturnType<typeof finishOutput>).findings.map(
          ({ agentId, headSha, evidenceLevel }) => [agentId, headSha, evidenceLevel],
        ),
      ).toEqual([
        ['specialist-a', head, 'static_tool'],
        ['specialist-b', head, 'test_reproduced'],
      ]);
      expect(review).toHaveBeenCalledTimes(2);

      const finishedLedger = ledger([...persisted.ledger.records, finish.record]);
      const replay = await dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: finishedLedger,
        nodeId: 'finish',
        event,
        outputs: persisted.outputs,
        copyOutput: copy,
        handlers: { finish: finishHandler },
      });
      expect(replay).toEqual({ kind: 'already_completed', nodeId: 'finish' });
      expect(finishHandler).toHaveBeenCalledOnce();
      expect(review).toHaveBeenCalledTimes(2);
      expect(calls.map((call) => call.mock.calls.length)).toEqual([1, 1]);

      const missingFinish = vi.fn(() => direct);
      await expect(
        dispatchWorkflowNode({
          document,
          contentDigest: digest,
          ledger: persisted.ledger,
          nodeId: 'finish',
          event,
          outputs: { 'specialist-a': persisted.outputs['specialist-a'] },
          copyOutput: copy,
          handlers: { finish: missingFinish },
        }),
      ).rejects.toThrow('Missing dependency output');
      expect(missingFinish).not.toHaveBeenCalled();
    },
  );
});
