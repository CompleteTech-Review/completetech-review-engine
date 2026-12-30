import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import {
  composeConsolidatedReview,
  MockReviewPublisher,
  runMockReview,
  type DryRunPayload,
  type MockPublishedReview,
} from '@ctr/review';
import { dispatchWorkflowNodeWithObservation } from '../src/workflow-stage-observations.js';
import type { WorkflowNodeDispatchInput } from '../src/workflow-node-dispatch.js';
import { createWorkflowDryPublisherHandler } from '../src/workflow-dry-publisher.js';

const tempDirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctr-stage-publisher-'));
  tempDirs.push(dir);
  return dir;
};
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const baseDocument = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const digest = 'a'.repeat(64);
const run = { tenantId: 'tenant-test', runId: 'run-test' };
const event = { type: 'pull_request' as const, admitted: true as const };
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));
const ledger = (records: WorkflowCompletionLedger['records'] = []): WorkflowCompletionLedger => ({
  key: baseDocument.key,
  version: baseDocument.version,
  contentDigest: digest,
  records,
});
const input = (
  nodeId: string,
  records: WorkflowCompletionLedger['records'] = [],
): WorkflowNodeDispatchInput => ({
  document: baseDocument,
  contentDigest: digest,
  ledger: ledger(records),
  nodeId,
  event,
  outputs: {},
  copyOutput,
});
const tickClock = (...times: number[]) => {
  let index = 0;
  return () => {
    const value = times[index];
    index += 1;
    if (value === undefined) throw new Error('clock exhausted');
    return value;
  };
};

const publisherDocument = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'observed-publisher-fixture',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'artifact',
      type: 'context_transform',
      dependsOn: ['start'],
      config: { transform: 'truncate', maxCharacters: 1000 },
    },
    {
      id: 'publish',
      type: 'publisher',
      dependsOn: ['artifact'],
      config: { channel: 'github', mode: 'dry_run', timeoutMs: 5_000 },
    },
    { id: 'finish', type: 'finish', dependsOn: ['publish'], config: {} },
  ],
});
const publisherDigest = 'd'.repeat(64);
const publisherLedger = (
  records: WorkflowCompletionLedger['records'] = [],
): WorkflowCompletionLedger => ({
  key: publisherDocument.key,
  version: publisherDocument.version,
  contentDigest: publisherDigest,
  records,
});
const makeCommentPayload = async (): Promise<DryRunPayload> =>
  composeConsolidatedReview(
    await runMockReview({
      tenantId: 'fixture-tenant',
      repository: 'fictional/widgets',
      pullRequestNumber: 42,
      headSha: 'a'.repeat(40),
      files: [],
    }),
  );
const publisherInput = (
  runId: string,
  payload: unknown,
  publisher: { publish: (value: DryRunPayload) => MockPublishedReview },
): WorkflowNodeDispatchInput => ({
  document: publisherDocument,
  contentDigest: publisherDigest,
  ledger: publisherLedger([
    { nodeId: 'start', status: 'succeeded' },
    { nodeId: 'artifact', status: 'succeeded' },
  ]),
  nodeId: 'publish',
  event,
  outputs: { artifact: payload },
  copyOutput,
  handlers: {
    publisher: createWorkflowDryPublisherHandler({
      sourceNodeId: 'artifact',
      repository: 'fictional/widgets',
      pullRequestNumber: 42,
      reviewedSha: 'a'.repeat(40),
      publisher,
    }),
  },
});

describe('offline workflow stage observations', () => {
  it('observes publisher writes, refusals, receipt mismatches, and terminal replay on one pinned graph', async () => {
    const payload = await makeCommentPayload();
    const dir = tempDir();
    const writer = new MockReviewPublisher(dir);
    const commentRun = await dispatchWorkflowNodeWithObservation(
      publisherInput('comment-run', payload, writer),
      { tenantId: 'tenant-test', runId: 'comment-run' },
      tickClock(100, 107),
    );
    expect(commentRun.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'publish', status: 'succeeded' },
      output: { reviewEvent: 'COMMENT', reviewEventPolicy: 'comment_only', dryRun: true },
    });
    expect(commentRun.observation).toMatchObject({
      run: { runId: 'comment-run' },
      workflow: { key: publisherDocument.key, version: 1, contentDigest: publisherDigest },
      node: { id: 'publish', type: 'publisher' },
      startedAt: 100,
      finishedAt: 107,
      status: 'succeeded',
    });
    expect(JSON.stringify(commentRun)).not.toContain(payload.review.body);
    expect(JSON.stringify(commentRun)).not.toContain(dir);
    expect(readdirSync(dir)).toHaveLength(1);

    const rejectedPayload = {
      ...payload,
      review: { ...payload.review, event: 'APPROVE' },
      summary: { ...payload.summary, reviewEvent: 'APPROVE' },
    } as DryRunPayload;
    const rejectedWriter = vi.fn(writer.publish.bind(writer));
    const rejected = await dispatchWorkflowNodeWithObservation(
      publisherInput('rejected-run', rejectedPayload, { publish: rejectedWriter }),
      { tenantId: 'tenant-test', runId: 'rejected-run' },
      tickClock(200, 204),
    );
    expect(rejected.result).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { nodeId: 'publish', status: 'failed' },
    });
    expect(rejected.observation).toMatchObject({
      startedAt: 200,
      finishedAt: 204,
      status: 'failed',
    });
    expect(rejectedWriter).not.toHaveBeenCalled();

    const thrownPath = join(dir, 'private-local-path');
    const refusing = await dispatchWorkflowNodeWithObservation(
      publisherInput('refusing-run', payload, {
        publish: () => {
          throw new Error(`refused at ${thrownPath}`);
        },
      }),
      { tenantId: 'tenant-test', runId: 'refusing-run' },
      tickClock(300, 309),
    );
    expect(refusing.result).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { nodeId: 'publish', status: 'failed' },
    });
    expect(refusing.observation).toMatchObject({
      startedAt: 300,
      finishedAt: 309,
      status: 'failed',
    });
    expect(JSON.stringify(refusing)).not.toContain(thrownPath);

    const mismatchedReceipt: MockPublishedReview = {
      reviewKey: 'different-review-key',
      repository: payload.repository,
      pullRequestNumber: payload.pullRequestNumber,
      review: payload.review,
    };
    const mismatch = await dispatchWorkflowNodeWithObservation(
      publisherInput('mismatch-run', payload, { publish: () => mismatchedReceipt }),
      { tenantId: 'tenant-test', runId: 'mismatch-run' },
      tickClock(400, 406),
    );
    expect(mismatch.result).toMatchObject({
      kind: 'executed',
      outcome: 'handler_failed',
      record: { nodeId: 'publish', status: 'failed' },
    });
    expect(mismatch.observation).toMatchObject({
      startedAt: 400,
      finishedAt: 406,
      status: 'failed',
    });
    expect(JSON.stringify(mismatch)).not.toContain(payload.review.body);

    const restoredLedger = publisherLedger([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'artifact', status: 'succeeded' },
      commentRun.result.kind === 'executed'
        ? commentRun.result.record
        : { nodeId: 'publish', status: 'failed' },
    ]);
    const replayWriter = vi.fn(writer.publish.bind(writer));
    const replay = await dispatchWorkflowNodeWithObservation(
      {
        ...publisherInput('comment-run', payload, { publish: replayWriter }),
        ledger: restoredLedger,
      },
      { tenantId: 'tenant-test', runId: 'comment-run' },
      tickClock(500),
    );
    expect(replay).toEqual({ result: { kind: 'already_completed', nodeId: 'publish' } });
    expect(replayWriter).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(1);

    const failedLedger = publisherLedger([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'artifact', status: 'succeeded' },
      { nodeId: 'publish', status: 'failed' },
    ]);
    expect(replayWorkflowGraph(publisherDocument, publisherDigest, failedLedger)).toMatchObject({
      completed: ['artifact', 'publish', 'start'],
      prevented: ['finish'],
    });
  });

  it('observes trigger and routing execution with deterministic bounded fields', async () => {
    const trigger = await dispatchWorkflowNodeWithObservation(
      input('start'),
      run,
      tickClock(10, 11),
    );
    expect(trigger.result).toMatchObject({
      kind: 'executed',
      record: { nodeId: 'start', status: 'succeeded' },
    });
    expect(trigger.observation).toEqual({
      run,
      workflow: { key: baseDocument.key, version: baseDocument.version, contentDigest: digest },
      node: { id: 'start', type: 'trigger' },
      startedAt: 10,
      finishedAt: 11,
      status: 'succeeded',
    });

    const route = await dispatchWorkflowNodeWithObservation(
      {
        ...input('route', [{ nodeId: 'start', status: 'succeeded' }]),
        outputs: { start: event },
        router: () => 'small',
      },
      run,
      tickClock(12, 14),
    );
    expect(route.result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    expect(route.observation).toMatchObject({
      node: { id: 'route', type: 'routing' },
      startedAt: 12,
      finishedAt: 14,
    });
  });

  it.each(['return', 'throw'] as const)(
    'captures the validated node identity when a specialist handler mutates it and then %ss',
    async (action) => {
      const records: WorkflowCompletionLedger['records'] = [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'route', status: 'succeeded' },
      ];
      const handler = vi.fn(({ node }: { node: { id: string } }) => {
        node.id = 'mutated';
        if (action === 'throw') throw new Error('private handler detail');
        return 'review';
      });
      const observed = await dispatchWorkflowNodeWithObservation(
        {
          ...input('targeted-review', records),
          outputs: { route: 'route-result' },
          handlers: { specialist_agent: handler },
        },
        run,
        tickClock(20, 25),
      );
      expect(observed.result).toMatchObject({
        kind: 'executed',
        outcome: action === 'throw' ? 'handler_failed' : 'succeeded',
        record: { nodeId: 'targeted-review', status: action === 'throw' ? 'failed' : 'succeeded' },
      });
      expect(observed.observation).toMatchObject({
        node: { id: 'targeted-review', type: 'specialist_agent' },
        startedAt: 20,
        finishedAt: 25,
        status: action === 'throw' ? 'failed' : 'succeeded',
      });
      expect(JSON.stringify(observed)).not.toContain('private handler detail');
    },
  );

  it.each(['shared_scanner', 'context_transform', 'model_turn'] as const)(
    'observes the %s callback as a bounded successful stage',
    async (nodeType) => {
      const source = WorkflowDocumentSchema.parse(
        JSON.parse(
          readFileSync(
            new URL('../../../docs/examples/workflow-document-v1.json', import.meta.url),
            'utf8',
          ),
        ),
      );
      const target = source.nodes.find((node) => node.type === nodeType);
      const triggerNode = source.nodes.find((node) => node.type === 'trigger');
      const finishNode = source.nodes.find((node) => node.type === 'finish');
      if (!target || !triggerNode || !finishNode) throw new Error('missing workflow fixture node');
      const graph = WorkflowDocumentSchema.parse({
        ...source,
        nodes: [
          triggerNode,
          { ...target, dependsOn: [triggerNode.id] },
          { ...finishNode, dependsOn: [target.id] },
        ],
      });
      const graphInput: WorkflowNodeDispatchInput = {
        document: graph,
        contentDigest: digest,
        ledger: {
          key: graph.key,
          version: graph.version,
          contentDigest: digest,
          records: [{ nodeId: triggerNode.id, status: 'succeeded' }],
        },
        nodeId: target.id,
        event,
        outputs: { [triggerNode.id]: event },
        copyOutput,
        handlers: {
          shared_scanner: () => ({ scanner: 'ran' }),
          context_transform: () => ({ transform: 'ran' }),
          model_turn: () => ({ model: 'ran' }),
        },
      };
      const observed = await dispatchWorkflowNodeWithObservation(
        graphInput,
        run,
        tickClock(30, 34),
      );
      expect(observed.result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      expect(observed.observation).toMatchObject({
        workflow: { key: graph.key, version: graph.version, contentDigest: digest },
        node: { id: target.id, type: nodeType },
        startedAt: 30,
        finishedAt: 34,
        status: 'succeeded',
      });
    },
  );

  it('does not observe replayed, unavailable, or rejected dispatches', async () => {
    const replayed = await dispatchWorkflowNodeWithObservation(
      input('start', [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'route', status: 'succeeded' },
      ]),
      run,
      tickClock(1),
    );
    expect(replayed).toEqual({ result: { kind: 'already_completed', nodeId: 'start' } });

    const unavailable = await dispatchWorkflowNodeWithObservation(
      { ...input('route', [{ nodeId: 'start', status: 'succeeded' }]), outputs: { start: event } },
      run,
      tickClock(2),
    );
    expect(unavailable).toEqual({
      result: { kind: 'unavailable', nodeId: 'route', nodeType: 'routing' },
    });

    const handler = vi.fn();
    await expect(
      dispatchWorkflowNodeWithObservation(input('route'), run, tickClock(3, 4)),
    ).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects invalid or backwards clocks before returning evidence', async () => {
    const handler = vi.fn().mockResolvedValue('small');
    const request = {
      ...input('route', [{ nodeId: 'start', status: 'succeeded' }]),
      outputs: { start: event },
      router: handler,
    };
    await expect(
      dispatchWorkflowNodeWithObservation(request, run, tickClock(Number.NaN)),
    ).rejects.toThrow('finite number');
    expect(handler).not.toHaveBeenCalled();
    await expect(
      dispatchWorkflowNodeWithObservation(request, run, tickClock(8, 7)),
    ).rejects.toThrow('moved backwards');
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
