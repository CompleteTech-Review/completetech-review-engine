import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import {
  composeConsolidatedReview,
  MockReviewPublisher,
  runMockReview,
  type DryRunPayload,
  type MockPublishedReview,
} from '@ctr/review';
import type { PinnedNodeCompletionSnapshot } from '../src/resume-pinned-node.js';
import {
  commitWorkflowNodeCompletion,
  type WorkflowCompletionCommitPort,
  type WorkflowCompletionCommitRequest,
} from '../src/workflow-completion-commit.js';
import {
  createWorkflowDryPublisherHandler,
  type LocalReviewPublisher,
  type WorkflowDryPublisherReceipt,
} from '../src/workflow-dry-publisher.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ctr-dry-publisher-replay-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TEMPLATE_KEY = 'dry-publisher-checkpoint-replay';
const DIGEST = 'c'.repeat(64);
const OTHER_DIGEST = 'd'.repeat(64);
const REPOSITORY = 'fictional/widgets';
const PR_NUMBER = 42;
const HEAD_SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const EVENT = { type: 'pull_request' as const, admitted: true as const };

const copyOutput = (value: unknown): unknown => deserialize(serialize(value));

function makeDocument(): WorkflowDocument {
  return WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: TEMPLATE_KEY,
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
        config: { channel: 'github', mode: 'dry_run', timeoutMs: 5_000 },
      },
      { id: 'finish', type: 'finish', dependsOn: ['publish'], config: {} },
    ],
  });
}

function makeSelection(overrides?: Partial<PinnedWorkflowSelection>): PinnedWorkflowSelection {
  return {
    tenantId: TENANT_ID,
    versionId: VERSION_ID,
    templateKey: TEMPLATE_KEY,
    expectedDigest: DIGEST,
    ...overrides,
  };
}

async function makePayload(): Promise<DryRunPayload> {
  const result = await runMockReview({
    tenantId: TENANT_ID,
    repository: REPOSITORY,
    pullRequestNumber: PR_NUMBER,
    headSha: HEAD_SHA,
    files: [],
  });
  return composeConsolidatedReview(result);
}

type LostResponseFault = 'commit_then_throw' | 'throw_before_commit';

interface OwnedCommitStore {
  readonly port: WorkflowCompletionCommitPort;
  readonly requests: WorkflowCompletionCommitRequest[];
  injectNextFault(fault: LostResponseFault): void;
  readSnapshot(): PinnedNodeCompletionSnapshot;
}

/**
 * Single-writer in-memory compare-and-commit port that stores serialized
 * snapshots so callers cannot alias durable checkpoint state.
 */
function createOwnedCommitStore(initial: PinnedNodeCompletionSnapshot): OwnedCommitStore {
  let durable = JSON.stringify(initial);
  let nextFault: LostResponseFault | undefined;
  const requests: WorkflowCompletionCommitRequest[] = [];

  const readSnapshot = (): PinnedNodeCompletionSnapshot =>
    JSON.parse(durable) as PinnedNodeCompletionSnapshot;

  const port: WorkflowCompletionCommitPort = {
    async compareAndCommit(request) {
      requests.push(request);
      const current = readSnapshot();
      const fault = nextFault;
      nextFault = undefined;

      if (
        request.tenantId !== current.ledger.tenantId ||
        request.runId !== current.ledger.runId ||
        request.versionId !== current.ledger.versionId
      ) {
        return 'conflict';
      }
      if (JSON.stringify(request.expectedLedger) !== JSON.stringify(current.ledger.ledger)) {
        return 'conflict';
      }

      if (fault === 'throw_before_commit') {
        throw new Error('simulated lost checkpoint response before durable commit');
      }

      const next: PinnedNodeCompletionSnapshot = {
        ledger: {
          tenantId: request.tenantId,
          runId: request.runId,
          versionId: request.versionId,
          ledger: request.ledger,
        },
        outputs: {
          tenantId: request.tenantId,
          runId: request.runId,
          versionId: request.versionId,
          values: request.outputs,
        },
      };
      durable = JSON.stringify(next);

      if (fault === 'commit_then_throw') {
        throw new Error('simulated lost checkpoint response after durable commit');
      }
      return 'committed';
    },
  };

  return {
    port,
    requests,
    injectNextFault(fault) {
      nextFault = fault;
    },
    readSnapshot,
  };
}

function makeInitialSnapshot(
  doc: WorkflowDocument,
  runId: string,
  payload: DryRunPayload,
): PinnedNodeCompletionSnapshot {
  const ledger: WorkflowCompletionLedger = {
    key: doc.key,
    version: doc.version,
    contentDigest: DIGEST,
    records: [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'review-output', status: 'succeeded' },
    ],
  };
  return {
    ledger: { tenantId: TENANT_ID, runId, versionId: VERSION_ID, ledger },
    outputs: {
      tenantId: TENANT_ID,
      runId,
      versionId: VERSION_ID,
      values: {
        start: EVENT,
        'review-output': payload,
      },
    },
  };
}

function spyPublisher(inner: LocalReviewPublisher): {
  publisher: LocalReviewPublisher;
  calls: DryRunPayload[];
  results: MockPublishedReview[];
} {
  const calls: DryRunPayload[] = [];
  const results: MockPublishedReview[] = [];
  return {
    calls,
    results,
    publisher: {
      publish(payload) {
        calls.push(structuredClone(payload));
        const published = inner.publish(payload);
        results.push(published);
        return published;
      },
    },
  };
}

function expectBoundedReceipt(
  value: unknown,
  payload: DryRunPayload,
): asserts value is WorkflowDryPublisherReceipt {
  expect(value).toEqual({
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
  });
  const receipt = value as Record<string, unknown>;
  expect(receipt).not.toHaveProperty('review');
  expect(receipt).not.toHaveProperty('body');
  expect(receipt).not.toHaveProperty('comments');
  expect(receipt).not.toHaveProperty('check');
}

describe('dry publisher checkpoint replay', () => {
  it('skips the publisher on replay when the lost checkpoint committed durably', async () => {
    const dir = createTempDir();
    const doc = makeDocument();
    const payload = await makePayload();
    const selection = makeSelection();
    const store = createOwnedCommitStore(makeInitialSnapshot(doc, payload.runId, payload));
    const mockPublisher = new MockReviewPublisher(dir);
    const firstSpy = spyPublisher(mockPublisher);

    // First attempt writes the local review, commits durably, then loses the response.
    const initialSnapshot = store.readSnapshot();
    const firstDispatch = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: initialSnapshot.ledger.ledger,
      nodeId: 'publish',
      event: EVENT,
      outputs: initialSnapshot.outputs.values,
      copyOutput,
      handlers: {
        publisher: createWorkflowDryPublisherHandler({
          sourceNodeId: 'review-output',
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: firstSpy.publisher,
        }),
      },
    });
    expect(firstDispatch.kind).toBe('executed');
    expect(firstSpy.calls).toHaveLength(1);
    expect(readdirSync(dir)).toHaveLength(1);

    store.injectNextFault('commit_then_throw');
    const lostAck = await commitWorkflowNodeCompletion({
      selection,
      runId: payload.runId,
      document: doc,
      contentDigest: DIGEST,
      snapshot: initialSnapshot,
      result: firstDispatch,
      copyOutput,
      port: store.port,
    });
    expect(lostAck).toEqual({ kind: 'acknowledgement_unknown' });
    expect(store.requests).toHaveLength(1);

    // Recovery reconstructs dispatch from the retained checkpoint using a fresh publisher instance.
    const retainedSnapshot = store.readSnapshot();
    const replayState = replayWorkflowGraph(doc, DIGEST, retainedSnapshot.ledger.ledger);
    expect(replayState.completed).toEqual(['publish', 'review-output', 'start']);
    expect(replayState.ready).toEqual(['finish']);

    const replaySpy = spyPublisher(new MockReviewPublisher(dir));
    const replayCopy = vi.fn(copyOutput);
    const replayDispatch = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: retainedSnapshot.ledger.ledger,
      nodeId: 'publish',
      event: EVENT,
      outputs: retainedSnapshot.outputs.values,
      copyOutput: replayCopy,
      handlers: {
        publisher: createWorkflowDryPublisherHandler({
          sourceNodeId: 'review-output',
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: replaySpy.publisher,
        }),
      },
    });
    expect(replayDispatch).toEqual({ kind: 'already_completed', nodeId: 'publish' });
    expect(replaySpy.calls).toHaveLength(0);
    expect(replayCopy).not.toHaveBeenCalled();

    // Committing an already_completed result does not invoke storage.
    const noOpCommit = await commitWorkflowNodeCompletion({
      selection,
      runId: payload.runId,
      document: doc,
      contentDigest: DIGEST,
      snapshot: retainedSnapshot,
      result: replayDispatch,
      copyOutput,
      port: store.port,
    });
    expect(noOpCommit).toEqual({ kind: 'not_committed', reason: 'already_completed' });
    expect(store.requests).toHaveLength(1);

    // Finish receives only the bounded receipt with the original run and head.
    let finishDependencies: Readonly<Record<string, unknown>> | undefined;
    const finishDispatch = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: retainedSnapshot.ledger.ledger,
      nodeId: 'finish',
      event: EVENT,
      outputs: retainedSnapshot.outputs.values,
      copyOutput,
      handlers: {
        finish: ({ dependencies }) => {
          finishDependencies = structuredClone(dependencies);
          const receipt = dependencies.publish as WorkflowDryPublisherReceipt;
          return {
            status: 'completed',
            runId: receipt.runId,
            reviewedSha: receipt.reviewedSha,
            reviewKey: receipt.reviewKey,
          };
        },
      },
    });
    expect(finishDispatch.kind).toBe('executed');
    expect(Object.keys(finishDependencies ?? {})).toEqual(['publish']);
    expectBoundedReceipt(finishDependencies?.publish, payload);

    const finishCommit = await commitWorkflowNodeCompletion({
      selection,
      runId: payload.runId,
      document: doc,
      contentDigest: DIGEST,
      snapshot: retainedSnapshot,
      result: finishDispatch,
      copyOutput,
      port: store.port,
    });
    expect(finishCommit.kind).toBe('committed');
    expect(replayWorkflowGraph(doc, DIGEST, store.readSnapshot().ledger.ledger).completed).toEqual([
      'finish',
      'publish',
      'review-output',
      'start',
    ]);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('replays an uncommitted publisher with identical key and content into one local record', async () => {
    const dir = createTempDir();
    const doc = makeDocument();
    const payload = await makePayload();
    const selection = makeSelection();
    const store = createOwnedCommitStore(makeInitialSnapshot(doc, payload.runId, payload));
    const mockPublisher = new MockReviewPublisher(dir);
    const firstSpy = spyPublisher(mockPublisher);

    // First attempt writes the local review, but the checkpoint fails before durable commit.
    const initialSnapshot = store.readSnapshot();
    const firstDispatch = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: initialSnapshot.ledger.ledger,
      nodeId: 'publish',
      event: EVENT,
      outputs: initialSnapshot.outputs.values,
      copyOutput,
      handlers: {
        publisher: createWorkflowDryPublisherHandler({
          sourceNodeId: 'review-output',
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: firstSpy.publisher,
        }),
      },
    });
    expect(firstDispatch.kind).toBe('executed');
    const filesAfterFirst = readdirSync(dir);
    expect(filesAfterFirst).toHaveLength(1);
    const firstFileContent = readFileSync(join(dir, filesAfterFirst[0]!), 'utf8');

    store.injectNextFault('throw_before_commit');
    const lostAck = await commitWorkflowNodeCompletion({
      selection,
      runId: payload.runId,
      document: doc,
      contentDigest: DIGEST,
      snapshot: initialSnapshot,
      result: firstDispatch,
      copyOutput,
      port: store.port,
    });
    expect(lostAck).toEqual({ kind: 'acknowledgement_unknown' });
    expect(store.requests).toHaveLength(1);

    // Recovery reconstructs from the retained checkpoint where publish is still ready.
    const retainedSnapshot = store.readSnapshot();
    const replayState = replayWorkflowGraph(doc, DIGEST, retainedSnapshot.ledger.ledger);
    expect(replayState.completed).toEqual(['review-output', 'start']);
    expect(replayState.ready).toEqual(['publish']);

    const replaySpy = spyPublisher(new MockReviewPublisher(dir));
    const replayDispatch = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: retainedSnapshot.ledger.ledger,
      nodeId: 'publish',
      event: EVENT,
      outputs: retainedSnapshot.outputs.values,
      copyOutput,
      handlers: {
        publisher: createWorkflowDryPublisherHandler({
          sourceNodeId: 'review-output',
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: replaySpy.publisher,
        }),
      },
    });
    expect(replayDispatch).toEqual(firstDispatch);
    expect(replaySpy.calls).toHaveLength(1);
    expect(replaySpy.results[0]?.reviewKey).toBe(firstSpy.results[0]?.reviewKey);
    expect(replaySpy.results[0]).toEqual(firstSpy.results[0]);

    // Still a single local record with identical serialized content.
    const filesAfterReplay = readdirSync(dir);
    expect(filesAfterReplay).toEqual(filesAfterFirst);
    expect(readFileSync(join(dir, filesAfterReplay[0]!), 'utf8')).toBe(firstFileContent);

    const committed = await commitWorkflowNodeCompletion({
      selection,
      runId: payload.runId,
      document: doc,
      contentDigest: DIGEST,
      snapshot: retainedSnapshot,
      result: replayDispatch,
      copyOutput,
      port: store.port,
    });
    expect(committed.kind).toBe('committed');
    expect(store.requests).toHaveLength(2);

    // Finish sees only the bounded receipt with the original run and head.
    const afterPublish = store.readSnapshot();
    expect(replayWorkflowGraph(doc, DIGEST, afterPublish.ledger.ledger).ready).toEqual(['finish']);
    let finishDependencies: Readonly<Record<string, unknown>> | undefined;
    const finishDispatch = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: afterPublish.ledger.ledger,
      nodeId: 'finish',
      event: EVENT,
      outputs: afterPublish.outputs.values,
      copyOutput,
      handlers: {
        finish: ({ dependencies }) => {
          finishDependencies = structuredClone(dependencies);
          return { status: 'completed' };
        },
      },
    });
    expect(finishDispatch.kind).toBe('executed');
    expect(Object.keys(finishDependencies ?? {})).toEqual(['publish']);
    expectBoundedReceipt(finishDependencies?.publish, payload);

    const storedRecord = mockPublisher.read(REPOSITORY, PR_NUMBER, payload.summary.reviewKey);
    expect(storedRecord.reviewKey).toBe(payload.summary.reviewKey);
    expect(storedRecord.review.event).toBe('COMMENT');
    expect(storedRecord.review.commit_id).toBe(HEAD_SHA);
  });

  it('rejects mismatched pins before invoking the publisher or commit port', async () => {
    const dir = createTempDir();
    const doc = makeDocument();
    const payload = await makePayload();
    const selection = makeSelection();
    const store = createOwnedCommitStore(makeInitialSnapshot(doc, payload.runId, payload));
    const snap = store.readSnapshot();
    const spy = spyPublisher(new MockReviewPublisher(dir));
    const copySpy = vi.fn(copyOutput);

    // Mismatched content digest rejects dispatch before copying or calling publisher.
    await expect(
      dispatchWorkflowNode({
        document: doc,
        contentDigest: OTHER_DIGEST,
        ledger: snap.ledger.ledger,
        nodeId: 'publish',
        event: EVENT,
        outputs: snap.outputs.values,
        copyOutput: copySpy,
        handlers: {
          publisher: createWorkflowDryPublisherHandler({
            sourceNodeId: 'review-output',
            repository: REPOSITORY,
            pullRequestNumber: PR_NUMBER,
            reviewedSha: HEAD_SHA,
            publisher: spy.publisher,
          }),
        },
      }),
    ).rejects.toThrow();
    expect(copySpy).not.toHaveBeenCalled();
    expect(spy.calls).toHaveLength(0);
    expect(readdirSync(dir)).toHaveLength(0);

    // Mismatched reviewed SHA fails inside the handler without writing a local record.
    const wrongShaResult = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: snap.ledger.ledger,
      nodeId: 'publish',
      event: EVENT,
      outputs: snap.outputs.values,
      copyOutput,
      handlers: {
        publisher: createWorkflowDryPublisherHandler({
          sourceNodeId: 'review-output',
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: OTHER_SHA,
          publisher: spy.publisher,
        }),
      },
    });
    expect(wrongShaResult).toEqual({
      kind: 'executed',
      record: { nodeId: 'publish', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(spy.calls).toHaveLength(0);
    expect(readdirSync(dir)).toHaveLength(0);

    // Execute a valid dispatch, then verify commit rejects every mismatched pin before writing.
    const validDispatch = await dispatchWorkflowNode({
      document: doc,
      contentDigest: DIGEST,
      ledger: snap.ledger.ledger,
      nodeId: 'publish',
      event: EVENT,
      outputs: snap.outputs.values,
      copyOutput,
      handlers: {
        publisher: createWorkflowDryPublisherHandler({
          sourceNodeId: 'review-output',
          repository: REPOSITORY,
          pullRequestNumber: PR_NUMBER,
          reviewedSha: HEAD_SHA,
          publisher: spy.publisher,
        }),
      },
    });
    expect(validDispatch.kind).toBe('executed');
    expect(spy.calls).toHaveLength(1);

    const badPins: {
      selection: PinnedWorkflowSelection;
      runId: string;
      contentDigest: string;
      snapshot: PinnedNodeCompletionSnapshot;
    }[] = [
      {
        selection: makeSelection({ tenantId: '22222222-2222-4222-8222-222222222222' }),
        runId: payload.runId,
        contentDigest: DIGEST,
        snapshot: snap,
      },
      {
        selection: makeSelection({ versionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
        runId: payload.runId,
        contentDigest: DIGEST,
        snapshot: snap,
      },
      {
        selection,
        runId: 'other-run-id',
        contentDigest: DIGEST,
        snapshot: snap,
      },
      {
        selection: makeSelection({ expectedDigest: OTHER_DIGEST }),
        runId: payload.runId,
        contentDigest: OTHER_DIGEST,
        snapshot: snap,
      },
      {
        selection: makeSelection({ templateKey: 'other-template' }),
        runId: payload.runId,
        contentDigest: DIGEST,
        snapshot: snap,
      },
      {
        selection,
        runId: payload.runId,
        contentDigest: DIGEST,
        snapshot: {
          ...snap,
          ledger: {
            ...snap.ledger,
            ledger: { ...snap.ledger.ledger, contentDigest: OTHER_DIGEST },
          },
        },
      },
      {
        selection,
        runId: payload.runId,
        contentDigest: DIGEST,
        snapshot: {
          ...snap,
          outputs: { ...snap.outputs, versionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
        },
      },
    ];

    for (const attempt of badPins) {
      await expect(
        commitWorkflowNodeCompletion({
          selection: attempt.selection,
          runId: attempt.runId,
          document: doc,
          contentDigest: attempt.contentDigest,
          snapshot: attempt.snapshot,
          result: validDispatch,
          copyOutput,
          port: store.port,
        }),
      ).rejects.toThrow();
    }
    expect(store.requests).toHaveLength(0);
  });
});
