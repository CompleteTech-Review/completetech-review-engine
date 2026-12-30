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
  const dir = mkdtempSync(join(tmpdir(), 'ctr-dry-publisher-'));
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
const OTHER_SHA = 'b'.repeat(40);
const DIGEST = 'c'.repeat(64);
const EVENT = { type: 'pull_request' as const, admitted: true as const };

function makeDocument(options?: {
  mode?: 'dry_run' | 'live';
  dependsOn?: string[];
  extraNode?: boolean;
}) {
  const nodes: Record<string, unknown>[] = [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'review-output',
      type: 'context_transform',
      dependsOn: ['start'],
      config: { transform: 'truncate', maxCharacters: 1000 },
    },
  ];
  if (options?.extraNode) {
    nodes.push({
      id: 'other-output',
      type: 'context_transform',
      dependsOn: ['start'],
      config: { transform: 'truncate', maxCharacters: 1000 },
    });
  }
  nodes.push({
    id: 'publish',
    type: 'publisher',
    dependsOn: options?.dependsOn ?? ['review-output'],
    config: { channel: 'github', mode: options?.mode ?? 'dry_run', timeoutMs: 5_000 },
  });
  nodes.push({ id: 'finish', type: 'finish', dependsOn: ['publish'], config: {} });
  return WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: 'dry-publisher-fixture',
    version: 1,
    nodes,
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

async function makePayload(overrides?: {
  repository?: string;
  pullRequestNumber?: number;
  headSha?: string;
}): Promise<DryRunPayload> {
  const result = await runMockReview({
    tenantId: 'fixture-tenant',
    repository: overrides?.repository ?? REPOSITORY,
    pullRequestNumber: overrides?.pullRequestNumber ?? PR_NUMBER,
    headSha: overrides?.headSha ?? HEAD_SHA,
    files: [],
  });
  return composeConsolidatedReview(result);
}

describe('workflow dry-run publisher handler', () => {
  it('publishes a COMMENT-only dry run through dispatchWorkflowNode and returns bounded receipt metadata', async () => {
    const dir = createTempDir();
    const doc = makeDocument();
    const payload = await makePayload();
    const mockPublisher = new MockReviewPublisher(dir);

    const result = await dispatchWorkflowNode({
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
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: mockPublisher,
        }),
      },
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
        repository: payload.repository,
        pullRequestNumber: PR_NUMBER,
        reviewedSha: HEAD_SHA,
        reviewEvent: 'COMMENT',
        reviewEventPolicy: 'comment_only',
        checkName: payload.check.name,
        checkConclusion: payload.check.conclusion,
        commentCount: payload.review.comments.length,
        dryRun: true,
      },
    });
    if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
      throw new Error('expected successful execution');
    }
    const receipt = result.output as Record<string, unknown>;
    expect(receipt).not.toHaveProperty('review');
    expect(receipt).not.toHaveProperty('body');
    expect(receipt).not.toHaveProperty('comments');
    expect(receipt).not.toHaveProperty('check');

    expect(readdirSync(dir)).toHaveLength(1);
    const stored = mockPublisher.read(REPOSITORY, PR_NUMBER, payload.summary.reviewKey);
    expect(stored.reviewKey).toBe(payload.summary.reviewKey);
    expect(stored.review.event).toBe('COMMENT');
    expect(stored.review.commit_id).toBe(HEAD_SHA);
  });

  it('matches repository identity case-insensitively on publish', async () => {
    const dir = createTempDir();
    const doc = makeDocument();
    const payload = await makePayload({ repository: 'Fictional/Widgets' });
    const mockPublisher = new MockReviewPublisher(dir);

    const result = await dispatchWorkflowNode({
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
          repository: 'fictional/widgets',
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: mockPublisher,
        }),
      },
    });

    expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('does not invoke publisher or copyOutput on replay when a terminal record exists', async () => {
    const dir = createTempDir();
    const doc = makeDocument();
    const publish = vi.fn<LocalReviewPublisher['publish']>();
    const copyOutput = vi.fn((value: unknown) => structuredClone(value));

    const replay = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: makeLedger(doc, [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'review-output', status: 'succeeded' },
        { nodeId: 'publish', status: 'succeeded' },
      ]),
      nodeId: 'publish',
      event: EVENT,
      outputs: {},
      copyOutput,
      handlers: {
        publisher: createWorkflowDryPublisherHandler({
          sourceNodeId: 'review-output',
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: { publish },
        }),
      },
    });

    expect(replay).toEqual({ kind: 'already_completed', nodeId: 'publish' });
    expect(publish).not.toHaveBeenCalled();
    expect(copyOutput).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('rejects live publisher mode without writing', async () => {
    const dir = createTempDir();
    const doc = makeDocument({ mode: 'live' });
    const payload = await makePayload();
    const publish = vi.fn<LocalReviewPublisher['publish']>();

    const result = await dispatchWorkflowNode({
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
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: { publish },
        }),
      },
    });

    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'publish', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(publish).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('accepts only the designated direct predecessor output', async () => {
    const dir = createTempDir();
    const doc = makeDocument({ dependsOn: ['review-output', 'other-output'], extraNode: true });
    const payload = await makePayload();
    const publish = vi.fn<LocalReviewPublisher['publish']>();

    // Designated predecessor is not a direct dependency.
    const wrongSource = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: makeLedger(doc, [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'review-output', status: 'succeeded' },
        { nodeId: 'other-output', status: 'succeeded' },
      ]),
      nodeId: 'publish',
      event: EVENT,
      outputs: { 'review-output': payload, 'other-output': payload },
      copyOutput: (value) => structuredClone(value),
      handlers: {
        publisher: createWorkflowDryPublisherHandler({
          sourceNodeId: 'start',
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: { publish },
        }),
      },
    });
    expect(wrongSource).toMatchObject({ outcome: 'handler_failed' });

    // Other predecessor has valid payload, designated predecessor does not.
    const wrongSlot = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: makeLedger(doc, [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'review-output', status: 'succeeded' },
        { nodeId: 'other-output', status: 'succeeded' },
      ]),
      nodeId: 'publish',
      event: EVENT,
      outputs: { 'review-output': { invalid: true }, 'other-output': payload },
      copyOutput: (value) => structuredClone(value),
      handlers: {
        publisher: createWorkflowDryPublisherHandler({
          sourceNodeId: 'review-output',
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: { publish },
        }),
      },
    });
    expect(wrongSlot).toMatchObject({ outcome: 'handler_failed' });
    expect(publish).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('rejects missing dependency outputs before invoking the publisher', async () => {
    const dir = createTempDir();
    const doc = makeDocument();
    const publish = vi.fn<LocalReviewPublisher['publish']>();

    await expect(
      dispatchWorkflowNode({
        document: doc,
        contentDigest: DIGEST,
        ledger: makeLedger(doc, [
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'review-output', status: 'succeeded' },
        ]),
        nodeId: 'publish',
        event: EVENT,
        outputs: {},
        copyOutput: (value) => structuredClone(value),
        handlers: {
          publisher: createWorkflowDryPublisherHandler({
            sourceNodeId: 'review-output',
            repository: REPOSITORY,
            pullRequestNumber: PR_NUMBER,
            reviewedSha: HEAD_SHA,
            publisher: { publish },
          }),
        },
      }),
    ).rejects.toThrow();

    expect(publish).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it.each([
    { label: 'repository mismatch', repository: 'other/widgets', pr: PR_NUMBER, sha: HEAD_SHA },
    { label: 'pull request mismatch', repository: REPOSITORY, pr: PR_NUMBER + 1, sha: HEAD_SHA },
    { label: 'reviewed SHA mismatch', repository: REPOSITORY, pr: PR_NUMBER, sha: OTHER_SHA },
  ])('rejects $label without writing', async ({ repository, pr, sha }) => {
    const dir = createTempDir();
    const doc = makeDocument();
    const payload = await makePayload();
    const publish = vi.fn<LocalReviewPublisher['publish']>();

    const result = await dispatchWorkflowNode({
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
          repository,
          pullRequestNumber: pr,
          reviewedSha: sha,
          publisher: { publish },
        }),
      },
    });

    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'publish', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(publish).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('rejects mismatched review commit_id or check head_sha without writing', async () => {
    const dir = createTempDir();
    const doc = makeDocument();
    const payload = await makePayload();
    const publish = vi.fn<LocalReviewPublisher['publish']>();
    const dispatch = (candidate: unknown) =>
      dispatchWorkflowNode({
        document: doc,
        contentDigest: DIGEST,
        ledger: makeLedger(doc, [
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'review-output', status: 'succeeded' },
        ]),
        nodeId: 'publish',
        event: EVENT,
        outputs: { 'review-output': candidate },
        copyOutput: (value) => structuredClone(value),
        handlers: {
          publisher: createWorkflowDryPublisherHandler({
            sourceNodeId: 'review-output',
            repository: REPOSITORY,
            pullRequestNumber: PR_NUMBER,
            reviewedSha: HEAD_SHA,
            publisher: { publish },
          }),
        },
      });

    await expect(
      dispatch({ ...payload, review: { ...payload.review, commit_id: OTHER_SHA } }),
    ).resolves.toMatchObject({ outcome: 'handler_failed' });
    await expect(
      dispatch({ ...payload, check: { ...payload.check, head_sha: OTHER_SHA } }),
    ).resolves.toMatchObject({ outcome: 'handler_failed' });
    expect(publish).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('rejects non-COMMENT reviews, non-comment_only policies and malformed payloads without writing', async () => {
    const dir = createTempDir();
    const doc = makeDocument();
    const payload = await makePayload();
    const publish = vi.fn<LocalReviewPublisher['publish']>();
    const dispatch = (candidate: unknown) =>
      dispatchWorkflowNode({
        document: doc,
        contentDigest: DIGEST,
        ledger: makeLedger(doc, [
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'review-output', status: 'succeeded' },
        ]),
        nodeId: 'publish',
        event: EVENT,
        outputs: { 'review-output': candidate },
        copyOutput: (value) => structuredClone(value),
        handlers: {
          publisher: createWorkflowDryPublisherHandler({
            sourceNodeId: 'review-output',
            repository: REPOSITORY,
            pullRequestNumber: PR_NUMBER,
            reviewedSha: HEAD_SHA,
            publisher: { publish },
          }),
        },
      });

    const cases: unknown[] = [
      null,
      'not-an-object',
      {},
      { ...payload, dryRun: false },
      { ...payload, writes: ['write'] },
      {
        ...payload,
        review: { ...payload.review, event: 'APPROVE' },
        summary: { ...payload.summary, reviewEvent: 'APPROVE' },
      },
      {
        ...payload,
        reviewEventPolicy: 'allow_approve',
        summary: { ...payload.summary, reviewEventPolicy: 'allow_approve' },
      },
    ];
    for (const candidate of cases) {
      await expect(dispatch(candidate)).resolves.toMatchObject({ outcome: 'handler_failed' });
    }
    expect(publish).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('records handler_failed when the local publisher fails to record', async () => {
    const doc = makeDocument();
    const payload = await makePayload();
    const publish = vi.fn<LocalReviewPublisher['publish']>(() => {
      throw new Error('disk full secret detail');
    });

    const result = await dispatchWorkflowNode({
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
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: { publish },
        }),
      },
    });

    expect(publish).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'publish', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(JSON.stringify(result)).not.toContain('disk full secret detail');
  });

  it('rejects a mismatched receipt returned by an injected publisher', async () => {
    const doc = makeDocument();
    const payload = await makePayload();
    const badReceipt: MockPublishedReview = {
      reviewKey: 'run:other',
      repository: payload.repository,
      pullRequestNumber: payload.pullRequestNumber,
      review: payload.review,
    };

    const result = await dispatchWorkflowNode({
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
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: { publish: () => badReceipt },
        }),
      },
    });

    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'publish', status: 'failed' },
      outcome: 'handler_failed',
    });
  });
});
