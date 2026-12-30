import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  mapWorkflowStateToCheck,
  WorkflowDocumentSchema,
  type Finding,
} from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';

const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'm1-parity-fixture',
  version: 3,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'review',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: {
        agent: 'm1-mock-specialist',
        manifestVersion: '1.0.0',
        timeoutMs: 500,
        maxCostMicrousd: 1,
      },
    },
    { id: 'finish', type: 'finish', dependsOn: ['review'], config: {} },
  ],
});
const input = { head, repository: 'fixture/repository', diff: '+ deterministic synthetic change' };
const finding = (
  id: string,
  severity: Finding['severity'],
  evidenceLevel: Finding['evidenceLevel'],
): Finding => ({
  id,
  fingerprint: `fingerprint-${id}`,
  agentId: 'm1-mock-specialist',
  title: `Synthetic ${id}`,
  body: 'Synthetic parity fixture finding.',
  severity,
  evidenceLevel,
  confidence: 0.95,
  file: 'src/example.ts',
  line: 1,
  status: 'open',
  headSha: head,
});
const cases: Array<{ name: string; findings: Finding[]; outcome: 'non_blocking' | 'blocking' }> = [
  { name: 'clean', findings: [], outcome: 'non_blocking' },
  {
    name: 'advisory',
    findings: [finding('advisory', 'medium', 'model_inferred')],
    outcome: 'non_blocking',
  },
  {
    name: 'blocking',
    findings: [finding('blocker', 'blocker', 'static_tool')],
    outcome: 'blocking',
  },
];

function mockReview(reviewInput: typeof input, findings: Finding[]) {
  if (reviewInput.head !== head) throw new Error('Unexpected head');
  return {
    agent: 'm1-mock-specialist',
    manifestVersion: '1.0.0',
    head: reviewInput.head,
    findings,
  };
}
function conclude(findings: Finding[]) {
  const decision = computeAgentDecision({ findings });
  const state =
    decision.outcome === 'blocking'
      ? 'changes_requested'
      : findings.length > 0
        ? 'approved_with_notes'
        : 'approved';
  return { decision, checkConclusion: mapWorkflowStateToCheck({ state }).checkConclusion };
}
const copyOutput = (value: unknown) => deserialize(serialize(value));

describe('offline M1 direct and dispatched parity', () => {
  it.each(cases)('matches direct execution for the $name fixture', async (fixture) => {
    const directReview = mockReview(input, fixture.findings);
    const direct = { ...directReview, ...conclude(directReview.findings) };
    const review = vi.fn(
      ({
        head: actualHead,
        dependencies,
      }: {
        head: string;
        dependencies: Readonly<Record<string, unknown>>;
      }) => {
        expect(dependencies).toEqual({ start: { type: 'pull_request', admitted: true } });
        return mockReview({ ...input, head: actualHead }, fixture.findings);
      },
    );
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [],
        agents: [{ key: 'm1-mock-specialist', manifestVersion: '1.0.0' }],
      },
      scan: vi.fn(),
      review,
    });
    const records: Array<{ nodeId: string; status: 'succeeded' | 'failed' }> = [];
    const outputs: Record<string, unknown> = {};
    const dispatch = (nodeId: string) =>
      dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: { key: document.key, version: document.version, contentDigest: digest, records },
        nodeId,
        event: { type: 'pull_request', admitted: true },
        outputs,
        copyOutput,
        handlers: {
          ...handlers,
          finish: ({ dependencies }) => dependencies.review,
        },
      });
    for (const nodeId of ['start', 'review', 'finish']) {
      const result = await dispatch(nodeId);
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (result.kind !== 'executed' || result.outcome !== 'succeeded')
        throw new Error('node failed');
      records.push(result.record);
      outputs[nodeId] = result.output;
    }
    const dispatchedReview = outputs.review as ReturnType<typeof mockReview>;
    const dispatched = { ...dispatchedReview, ...conclude(dispatchedReview.findings) };
    expect(dispatched).toEqual(direct);
    expect(dispatched.head).toBe(head);
    expect(dispatched.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual(
      direct.findings.map(({ evidenceLevel }) => evidenceLevel),
    );
    expect(conclude(dispatched.findings).decision.outcome).toBe(fixture.outcome);
    expect(conclude(dispatched.findings).checkConclusion).toBe(
      fixture.outcome === 'blocking' ? 'failure' : 'success',
    );
    expect(outputs.finish).toEqual(outputs.review);
    expect(await dispatch('review')).toEqual({ kind: 'already_completed', nodeId: 'review' });
    expect(review).toHaveBeenCalledOnce();
  });

  it('does not grant parity when specialist execution fails', async () => {
    const review = vi.fn().mockRejectedValue(new Error('synthetic specialist failure'));
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [],
        agents: [{ key: 'm1-mock-specialist', manifestVersion: '1.0.0' }],
      },
      scan: vi.fn(),
      review,
    });
    const records = [{ nodeId: 'start', status: 'succeeded' as const }];
    const result = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: { key: document.key, version: document.version, contentDigest: digest, records },
      nodeId: 'review',
      event: { type: 'pull_request', admitted: true },
      outputs: { start: { type: 'pull_request', admitted: true } },
      copyOutput,
      handlers,
    });
    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'review', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(review).toHaveBeenCalledOnce();
    expect(result).not.toEqual(expect.objectContaining({ output: expect.anything() }));
  });

  it('does not grant parity when the pinned specialist version changes', async () => {
    const review = vi.fn();
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [],
        agents: [{ key: 'm1-mock-specialist', manifestVersion: '2.0.0' }],
      },
      scan: vi.fn(),
      review,
    });
    const result = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: {
        key: document.key,
        version: document.version,
        contentDigest: digest,
        records: [{ nodeId: 'start', status: 'succeeded' }],
      },
      nodeId: 'review',
      event: { type: 'pull_request', admitted: true },
      outputs: { start: { type: 'pull_request', admitted: true } },
      copyOutput,
      handlers,
    });
    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'review', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(review).not.toHaveBeenCalled();
  });
});
