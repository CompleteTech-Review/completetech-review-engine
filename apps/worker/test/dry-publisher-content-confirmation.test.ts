import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import {
  composeConsolidatedReview,
  MockReviewPublisher,
  runMockReview,
  type DryRunPayload,
  type MockPublishedReview,
} from '@ctr/review';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';
import {
  createWorkflowDryPublisherHandler,
  type LocalReviewPublisher,
} from '../src/workflow-dry-publisher.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ctr-dry-publisher-confirm-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const REPOSITORY = 'fictional/widgets';
const PR_NUMBER = 42;
const HEAD_SHA = 'a'.repeat(40);
const DIGEST = 'c'.repeat(64);
const EVENT = { type: 'pull_request' as const, admitted: true as const };

function makeDocument(mode: 'dry_run' | 'live' = 'dry_run') {
  return WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: 'dry-publisher-content-confirmation',
    version: 1,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      {
        id: 'review-output',
        type: 'context_transform',
        dependsOn: ['start'],
        config: { transform: 'truncate', maxCharacters: 1000 },
      },
      {
        id: 'publish',
        type: 'publisher',
        dependsOn: ['review-output'],
        config: { channel: 'github', mode, timeoutMs: 5_000 },
      },
      { id: 'finish', type: 'finish', dependsOn: ['publish'], config: {} },
    ],
  });
}

function makeLedger(
  doc: ReturnType<typeof makeDocument>,
  records: WorkflowCompletionLedger['records'],
): WorkflowCompletionLedger {
  return {
    key: doc.key,
    version: doc.version,
    contentDigest: DIGEST,
    records,
  };
}

async function makePayloadWithComments(repository = REPOSITORY): Promise<DryRunPayload> {
  const result = await runMockReview({
    tenantId: 'fixture-tenant',
    repository,
    pullRequestNumber: PR_NUMBER,
    headSha: HEAD_SHA,
    files: [],
  });
  const base = composeConsolidatedReview(result);
  return {
    ...base,
    review: {
      ...base.review,
      body: 'Consolidated review body\n\nSummary of findings.',
      comments: [
        {
          path: 'src/math.ts',
          line: 10,
          side: 'RIGHT',
          body: 'Ordinary reply explaining why this branch can return early.',
        },
        {
          path: 'src/widget.ts',
          start_line: 20,
          start_side: 'RIGHT',
          line: 24,
          side: 'RIGHT',
          body: 'Consider the guarded return.\n```suggestion\nif (!item) return null;\n```',
        },
      ],
    },
  };
}

async function dispatchPublish(
  payload: DryRunPayload,
  publisher: LocalReviewPublisher,
  options?: { expectedRepository?: string; mode?: 'dry_run' | 'live' },
) {
  const doc = makeDocument(options?.mode ?? 'dry_run');
  return dispatchWorkflowNode({
    document: doc,
    contentDigest: DIGEST,
    ledger: makeLedger(doc, [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'review-output', status: 'succeeded' },
    ]),
    nodeId: 'publish',
    event: EVENT,
    outputs: { 'review-output': payload },
    copyOutput: (value) => structuredClone(value),
    handlers: {
      publisher: createWorkflowDryPublisherHandler({
        sourceNodeId: 'review-output',
        repository: options?.expectedRepository ?? REPOSITORY,
        pullRequestNumber: PR_NUMBER,
        reviewedSha: HEAD_SHA,
        publisher,
      }),
    },
  });
}

function receiptFrom(payload: DryRunPayload): MockPublishedReview {
  return {
    reviewKey: payload.summary.reviewKey,
    repository: payload.repository,
    pullRequestNumber: payload.pullRequestNumber,
    review: structuredClone(payload.review),
  };
}

describe('dry-run publisher content confirmation', () => {
  it('succeeds on a real MockReviewPublisher round trip in a temporary directory', async () => {
    const dir = createTempDir();
    const payload = await makePayloadWithComments('Fictional/Widgets');
    const mockPublisher = new MockReviewPublisher(dir);

    const result = await dispatchPublish(payload, mockPublisher, {
      expectedRepository: 'fictional/widgets',
    });

    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'publish', status: 'succeeded' },
      output: {
        kind: 'mock_dry_run_published',
        channel: 'github',
        mode: 'dry_run',
        runId: payload.runId,
        reviewKey: payload.summary.reviewKey,
        repository: 'Fictional/Widgets',
        pullRequestNumber: PR_NUMBER,
        reviewedSha: HEAD_SHA,
        reviewEvent: 'COMMENT',
        reviewEventPolicy: 'comment_only',
        checkName: payload.check.name,
        checkConclusion: payload.check.conclusion,
        commentCount: 2,
        dryRun: true,
      },
    });
    expect(readdirSync(dir)).toHaveLength(1);
    const stored = mockPublisher.read('fictional/widgets', PR_NUMBER, payload.summary.reviewKey);
    expect(stored.review).toEqual(payload.review);
  });

  it('preserves case-insensitive repository matching for injected receipts with exact content', async () => {
    const payload = await makePayloadWithComments('Fictional/Widgets');
    const receipt = receiptFrom(payload);

    const result = await dispatchPublish(
      payload,
      {
        publish: () => ({
          ...receipt,
          repository: 'FICTIONAL/WIDGETS',
        }),
      },
      { expectedRepository: 'fictional/widgets' },
    );

    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: {
        kind: 'mock_dry_run_published',
        commentCount: 2,
      },
    });
  });

  it('rejects an adapter that mutates its payload argument and returns it', async () => {
    const payload = await makePayloadWithComments();
    const publish = vi.fn<LocalReviewPublisher['publish']>((submitted) => {
      const mutableComment = submitted.review.comments[0] as unknown as Record<string, unknown>;
      mutableComment.body = 'tampered secret detail';
      return {
        reviewKey: submitted.summary.reviewKey,
        repository: submitted.repository,
        pullRequestNumber: submitted.pullRequestNumber,
        review: submitted.review,
      };
    });

    const result = await dispatchPublish(payload, { publish });

    expect(publish).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'publish', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(JSON.stringify(result)).not.toContain('tampered secret detail');
  });

  it('rejects a mismatched ordinary reply without exposing comment content', async () => {
    const payload = await makePayloadWithComments();
    const receipt = receiptFrom(payload);
    const badReceipt: MockPublishedReview = {
      ...receipt,
      review: {
        ...receipt.review,
        comments: receipt.review.comments.map((comment, index) =>
          index === 0
            ? { ...comment, body: 'Different ordinary reply text that should be rejected.' }
            : comment,
        ),
      },
    };

    const result = await dispatchPublish(payload, { publish: () => badReceipt });

    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'publish', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(JSON.stringify(result)).not.toContain('Different ordinary reply text');
  });

  it('rejects missing, reordered, changed, and extra review content', async () => {
    const payload = await makePayloadWithComments();

    type MutableReceipt = {
      reviewKey: string;
      repository: string;
      pullRequestNumber: number;
      review: {
        event: string;
        commit_id: string;
        body: string;
        comments: Array<Record<string, unknown>>;
        extra?: string;
      };
    };

    const mutations: Array<{ name: string; mutate: (receipt: MutableReceipt) => void }> = [
      {
        name: 'changed review body',
        mutate: (receipt) => {
          receipt.review.body = 'Altered consolidated review body.';
        },
      },
      {
        name: 'missing comment',
        mutate: (receipt) => {
          receipt.review.comments = receipt.review.comments.slice(0, 1);
        },
      },
      {
        name: 'extra comment',
        mutate: (receipt) => {
          receipt.review.comments.push({
            path: 'src/extra.ts',
            line: 1,
            side: 'RIGHT',
            body: 'Unexpected extra comment.',
          });
        },
      },
      {
        name: 'reordered comments',
        mutate: (receipt) => {
          receipt.review.comments.reverse();
        },
      },
      {
        name: 'changed comment path',
        mutate: (receipt) => {
          receipt.review.comments[0] = {
            ...receipt.review.comments[0]!,
            path: 'src/other.ts',
          };
        },
      },
      {
        name: 'changed comment line',
        mutate: (receipt) => {
          receipt.review.comments[0] = {
            ...receipt.review.comments[0]!,
            line: 11,
          };
        },
      },
      {
        name: 'changed comment side',
        mutate: (receipt) => {
          receipt.review.comments[0] = {
            ...receipt.review.comments[0]!,
            side: 'LEFT',
          };
        },
      },
      {
        name: 'changed multi-line start_line',
        mutate: (receipt) => {
          const second = receipt.review.comments[1]!;
          receipt.review.comments[1] = {
            ...second,
            start_line: 19,
            start_side: 'RIGHT',
          };
        },
      },
      {
        name: 'missing multi-line start position',
        mutate: (receipt) => {
          const second = receipt.review.comments[1]!;
          receipt.review.comments[1] = {
            path: second.path,
            line: second.line,
            side: second.side,
            body: second.body,
          };
        },
      },
      {
        name: 'changed suggestion text',
        mutate: (receipt) => {
          receipt.review.comments[1] = {
            ...receipt.review.comments[1]!,
            body: 'Consider the guarded return.\n```suggestion\nif (!item) return undefined;\n```',
          };
        },
      },
      {
        name: 'extra property on review',
        mutate: (receipt) => {
          receipt.review.extra = 'unexpected';
        },
      },
      {
        name: 'extra property on comment',
        mutate: (receipt) => {
          receipt.review.comments[0]!.extra = 'unexpected';
        },
      },
    ];

    for (const { name, mutate } of mutations) {
      const receipt = receiptFrom(payload) as unknown as MutableReceipt;
      mutate(receipt);

      const result = await dispatchPublish(payload, {
        publish: () => receipt as unknown as MockPublishedReview,
      });
      expect(result, name).toEqual({
        kind: 'executed',
        record: { nodeId: 'publish', status: 'failed' },
        outcome: 'handler_failed',
      });
    }
  });

  it('keeps live mode disabled', async () => {
    const payload = await makePayloadWithComments();
    const publish = vi.fn<LocalReviewPublisher['publish']>();

    const result = await dispatchPublish(payload, { publish }, { mode: 'live' });

    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'publish', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(publish).not.toHaveBeenCalled();
  });
});
