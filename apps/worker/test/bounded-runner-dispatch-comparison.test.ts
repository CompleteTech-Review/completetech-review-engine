import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import { MOCK_AGENT, composeConsolidatedReview, type ReviewInput } from '@ctr/review';
import { executeMockStageSequence } from '../src/mock-stage.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const checkedInExample = JSON.parse(
  readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
);
const document = WorkflowDocumentSchema.parse({
  ...checkedInExample,
  nodes: checkedInExample.nodes.map((node: { id: string; config: Record<string, unknown> }) =>
    node.id === 'targeted-review'
      ? {
          ...node,
          config: { ...node.config, agent: MOCK_AGENT.key, manifestVersion: MOCK_AGENT.version },
        }
      : node,
  ),
});
const digest = 'b'.repeat(64);
const head = 'a'.repeat(40);
const event = { type: 'pull_request' as const, admitted: true as const };
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));
const emptyLedger = (): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records: [],
});
const cases: { name: string; files: ReviewInput['files'] }[] = [
  { name: 'clean', files: [{ path: 'README.md', content: 'A concise documentation change.\n' }] },
  {
    name: 'advisory',
    files: [{ path: 'src/feature.ts', content: 'export const answer = 42;\n' }],
  },
  {
    name: 'blocking',
    files: [
      {
        path: 'src/feature.ts',
        content: 'export function run(input: string) { return eval(input); }\n',
      },
      { path: 'src/feature.test.ts', content: 'export {};\n' },
    ],
  },
];

function reviewInput(files: ReviewInput['files']): ReviewInput {
  return {
    tenantId: 'tenant-synthetic',
    repository: 'example/synthetic',
    pullRequestNumber: 17,
    headSha: head,
    files,
  };
}

describe('bounded mock runner and Fast dispatch comparison', () => {
  it.each(cases)('matches the direct bounded stage for $name input', async ({ files }) => {
    const input = reviewInput(files);
    const direct = await executeMockStageSequence(
      input,
      10_000,
      new AbortController().signal,
      false,
    );
    const route = vi.fn(({ preset }: { preset: string }) => ({ preset, target: MOCK_AGENT.key }));
    const review = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
      const stage = await executeMockStageSequence(input, 10_000, signal, false);
      return { agent: MOCK_AGENT.key, manifestVersion: MOCK_AGENT.version, head, stage };
    });
    const scan = vi.fn();
    const finish = vi.fn(
      ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) =>
        dependencies['targeted-review'],
    );
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [],
        agents: [{ key: MOCK_AGENT.key, manifestVersion: MOCK_AGENT.version }],
      },
      scan,
      review,
    });
    const records: WorkflowCompletionLedger['records'] = [];
    const outputs: Record<string, unknown> = {};
    const dispatch = (nodeId: string) =>
      dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: { ...emptyLedger(), records },
        nodeId,
        event,
        outputs,
        copyOutput,
        router: route,
        handlers: { ...handlers, finish },
      });

    for (const nodeId of ['start', 'route', 'targeted-review', 'finish']) {
      const result = await dispatch(nodeId);
      expect(result).toMatchObject({
        kind: 'executed',
        record: { nodeId, status: 'succeeded' },
        outcome: 'succeeded',
      });
      if (result.kind !== 'executed' || result.outcome !== 'succeeded')
        throw new Error(`Fast node ${nodeId} did not succeed`);
      records.push(result.record);
      outputs[nodeId] = result.output;
    }

    const dispatched = outputs['targeted-review'] as {
      agent: string;
      manifestVersion: string;
      head: string;
      stage: typeof direct;
    };
    expect(route).toHaveBeenCalledExactlyOnceWith({
      preset: 'fixture-fast',
      dependencies: { start: event },
    });
    expect(review).toHaveBeenCalledOnce();
    expect(scan).not.toHaveBeenCalled();
    expect(dispatched).toMatchObject({
      agent: MOCK_AGENT.key,
      manifestVersion: MOCK_AGENT.version,
      head,
    });
    expect(dispatched.stage.executionStatus).toBe('completed');
    expect(dispatched.stage.headSha).toBe(head);
    expect(dispatched.stage.decision).toBe(direct.decision);
    expect(dispatched.stage.evidence.result?.findings.map(({ id }) => id)).toEqual(
      direct.evidence.result?.findings.map(({ id }) => id),
    );
    const directDryRun = composeConsolidatedReview(direct.evidence.result!);
    const dispatchedDryRun = composeConsolidatedReview(dispatched.stage.evidence.result!);
    expect(dispatchedDryRun).toMatchObject({
      dryRun: true,
      headSha: directDryRun.headSha,
      summary: directDryRun.summary,
      review: directDryRun.review,
      check: directDryRun.check,
    });
    expect(outputs.finish).toEqual(outputs['targeted-review']);
  });

  it('keeps an already cancelled run incomplete and prevents successful finish', async () => {
    const input = reviewInput(cases[0]!.files);
    const controller = new AbortController();
    controller.abort();
    const direct = await executeMockStageSequence(input, 10_000, controller.signal, false);
    expect(direct).toMatchObject({
      executionStatus: 'cancelled',
      decision: 'incomplete',
      headSha: head,
      evidence: { reason: 'cancelled' },
    });

    const route = vi.fn(() => ({ target: MOCK_AGENT.key }));
    const review = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
      const stage = await executeMockStageSequence(input, 10_000, signal, false);
      return { agent: MOCK_AGENT.key, manifestVersion: MOCK_AGENT.version, head, stage };
    });
    const finish = vi.fn();
    const handlers = createScannerSpecialistHandlers({
      head,
      inventory: {
        scanners: [],
        agents: [{ key: MOCK_AGENT.key, manifestVersion: MOCK_AGENT.version }],
      },
      scan: vi.fn(),
      review,
      signal: controller.signal,
    });
    const records: WorkflowCompletionLedger['records'] = [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
    ];
    const outputs = {
      start: event,
      route: { target: MOCK_AGENT.key },
    };
    const base = {
      document,
      contentDigest: digest,
      event,
      outputs,
      copyOutput,
      handlers: { ...handlers, finish },
    };
    const specialist = await dispatchWorkflowNode({
      ...base,
      ledger: { ...emptyLedger(), records },
      nodeId: 'targeted-review',
    });
    expect(specialist).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { nodeId: 'targeted-review', status: 'failed' },
    });
    if (specialist.kind !== 'executed') throw new Error('specialist was not attempted');
    await expect(
      dispatchWorkflowNode({
        ...base,
        ledger: { ...emptyLedger(), records: [...records, specialist.record] },
        nodeId: 'finish',
      }),
    ).rejects.toThrow();
    expect(review).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    expect(route).not.toHaveBeenCalled();
  });
});
