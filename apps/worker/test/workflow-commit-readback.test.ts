import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import type { PinnedNodeCompletionSnapshot } from '../src/resume-pinned-node.js';
import {
  reconcileWorkflowCommitReadback,
  type WorkflowCommitReadbackReader,
} from '../src/workflow-commit-readback.js';
import {
  commitWorkflowNodeCompletion,
  type WorkflowCompletionCommitRequest,
} from '../src/workflow-completion-commit.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const versionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'run-1';
const digest = '1'.repeat(64);

const fastSelection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: 'fixture-fast',
  expectedDigest: digest,
};

const fastDocument = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);

const dualSelection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: 'fixture-independent-dual',
  expectedDigest: digest,
};

const dualDocument = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(
      new URL('../../../docs/examples/workflow-independent-dual-v1.json', import.meta.url),
      'utf8',
    ),
  ),
);

const copy = (value: unknown) => deserialize(serialize(value));

const makeSnapshot = (
  ledger: WorkflowCompletionLedger,
  values: Record<string, unknown>,
  overrides?: Partial<{ tenantId: string; runId: string; versionId: string }>,
): PinnedNodeCompletionSnapshot => ({
  ledger: {
    tenantId: overrides?.tenantId ?? tenantId,
    runId: overrides?.runId ?? runId,
    versionId: overrides?.versionId ?? versionId,
    ledger,
  },
  outputs: {
    tenantId: overrides?.tenantId ?? tenantId,
    runId: overrides?.runId ?? runId,
    versionId: overrides?.versionId ?? versionId,
    values,
  },
});

const fastPredecessor: WorkflowCompletionLedger = {
  key: fastDocument.key,
  version: fastDocument.version,
  contentDigest: digest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};

const fastOutputs: Record<string, unknown> = {
  start: { type: 'pull_request', admitted: true },
};

const readerReturning = (
  snapshot: PinnedNodeCompletionSnapshot | undefined,
  onRead?: (scope: { tenantId: string; runId: string; versionId: string }) => void,
): WorkflowCommitReadbackReader => ({
  async readSnapshot(scope) {
    onRead?.(scope);
    return snapshot;
  },
});

describe('reconcileWorkflowCommitReadback', () => {
  it('confirms a committed result when a local store threw after committing', async () => {
    let stored = makeSnapshot(fastPredecessor, fastOutputs);
    let capturedRequest: WorkflowCompletionCommitRequest | undefined;
    let handlerCalls = 0;
    let commitCalls = 0;

    const result = await dispatchWorkflowNode({
      document: fastDocument,
      contentDigest: digest,
      ledger: fastPredecessor,
      nodeId: 'route',
      event: { type: 'pull_request', admitted: true },
      outputs: fastOutputs,
      copyOutput: copy,
      router: () => {
        handlerCalls += 1;
        return { route: 'fast' };
      },
    });

    const commitOutcome = await commitWorkflowNodeCompletion({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      snapshot: stored,
      result,
      copyOutput: copy,
      port: {
        async compareAndCommit(request) {
          commitCalls += 1;
          capturedRequest = request;
          stored = makeSnapshot(request.ledger, { ...request.outputs });
          throw new Error('lost acknowledgement after commit');
        },
      },
    });

    expect(commitOutcome).toEqual({ kind: 'acknowledgement_unknown' });
    expect(handlerCalls).toBe(1);
    expect(commitCalls).toBe(1);

    let readCalls = 0;
    const readback = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request: capturedRequest!,
      reader: readerReturning(stored, () => {
        readCalls += 1;
      }),
      outputsEqual: isDeepStrictEqual,
    });

    expect(readback).toEqual({
      kind: 'confirmed_committed',
      ledger: capturedRequest!.ledger,
      outputs: {
        start: { type: 'pull_request', admitted: true },
        route: { route: 'fast' },
      },
    });
    expect(readCalls).toBe(1);
    expect(handlerCalls).toBe(1);
    expect(commitCalls).toBe(1);
  });

  it('reports unchanged predecessor when a local store threw before committing', async () => {
    const stored = makeSnapshot(fastPredecessor, fastOutputs);
    let capturedRequest: WorkflowCompletionCommitRequest | undefined;
    let handlerCalls = 0;
    let commitCalls = 0;

    const result = await dispatchWorkflowNode({
      document: fastDocument,
      contentDigest: digest,
      ledger: fastPredecessor,
      nodeId: 'route',
      event: { type: 'pull_request', admitted: true },
      outputs: fastOutputs,
      copyOutput: copy,
      router: () => {
        handlerCalls += 1;
        return { route: 'fast' };
      },
    });

    const commitOutcome = await commitWorkflowNodeCompletion({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      snapshot: stored,
      result,
      copyOutput: copy,
      port: {
        async compareAndCommit(request) {
          commitCalls += 1;
          capturedRequest = request;
          throw new Error('connection dropped before commit');
        },
      },
    });

    expect(commitOutcome).toEqual({ kind: 'acknowledgement_unknown' });

    let readCalls = 0;
    const readback = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request: capturedRequest!,
      reader: readerReturning(stored, () => {
        readCalls += 1;
      }),
      outputsEqual: isDeepStrictEqual,
    });

    expect(readback).toEqual({
      kind: 'unchanged_predecessor',
      ledger: fastPredecessor,
    });
    expect(readCalls).toBe(1);
    expect(handlerCalls).toBe(1);
    expect(commitCalls).toBe(1);
  });

  it('rejects a changed output under an identical ledger', async () => {
    const proposedLedger: WorkflowCompletionLedger = {
      ...fastPredecessor,
      records: [...fastPredecessor.records, { nodeId: 'route', status: 'succeeded' }],
    };
    const request: WorkflowCompletionCommitRequest = {
      tenantId,
      runId,
      versionId,
      expectedLedger: fastPredecessor,
      ledger: proposedLedger,
      outputs: {
        start: { type: 'pull_request', admitted: true },
        route: { route: 'fast' },
      },
    };
    const observed = makeSnapshot(proposedLedger, {
      start: { type: 'pull_request', admitted: true },
      route: { route: 'deep' },
    });

    const readback = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request,
      reader: readerReturning(observed),
      outputsEqual: isDeepStrictEqual,
    });

    expect(readback).toEqual({ kind: 'conflict', reason: 'outputs_mismatch' });
  });

  it('confirms a failed node recorded without output and rejects unexpected output', async () => {
    const failed = await dispatchWorkflowNode({
      document: fastDocument,
      contentDigest: digest,
      ledger: fastPredecessor,
      nodeId: 'route',
      event: { type: 'pull_request', admitted: true },
      outputs: fastOutputs,
      copyOutput: copy,
      router: () => {
        throw new Error('router failure');
      },
    });
    let capturedRequest: WorkflowCompletionCommitRequest | undefined;
    await commitWorkflowNodeCompletion({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      snapshot: makeSnapshot(fastPredecessor, fastOutputs),
      result: failed,
      copyOutput: copy,
      port: {
        async compareAndCommit(request) {
          capturedRequest = request;
          return 'acknowledgement_unknown';
        },
      },
    });

    const confirmed = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request: capturedRequest!,
      reader: readerReturning(makeSnapshot(capturedRequest!.ledger, { ...fastOutputs })),
      outputsEqual: isDeepStrictEqual,
    });
    expect(confirmed).toEqual({
      kind: 'confirmed_committed',
      ledger: capturedRequest!.ledger,
      outputs: fastOutputs,
    });

    const withUnexpectedOutput = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request: capturedRequest!,
      reader: readerReturning(
        makeSnapshot(capturedRequest!.ledger, {
          ...fastOutputs,
          route: { fabricated: true },
        }),
      ),
      outputsEqual: isDeepStrictEqual,
    });
    expect(withUnexpectedOutput).toEqual({ kind: 'conflict', reason: 'outputs_mismatch' });
  });

  it('reports binding mismatch for the wrong run, tenant, or version', async () => {
    const proposedLedger: WorkflowCompletionLedger = {
      ...fastPredecessor,
      records: [...fastPredecessor.records, { nodeId: 'route', status: 'succeeded' }],
    };
    const request: WorkflowCompletionCommitRequest = {
      tenantId,
      runId,
      versionId,
      expectedLedger: fastPredecessor,
      ledger: proposedLedger,
      outputs: {
        start: { type: 'pull_request', admitted: true },
        route: { route: 'fast' },
      },
    };

    for (const overrides of [
      { runId: 'run-2' },
      { tenantId: '22222222-2222-4222-8222-222222222222' },
      { versionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
    ]) {
      const readback = await reconcileWorkflowCommitReadback({
        selection: fastSelection,
        runId,
        document: fastDocument,
        contentDigest: digest,
        request,
        reader: readerReturning(makeSnapshot(proposedLedger, { ...request.outputs }, overrides)),
        outputsEqual: isDeepStrictEqual,
      });
      expect(readback).toEqual({ kind: 'conflict', reason: 'binding_mismatch' });
    }
  });

  it('treats concurrent sibling advancement conservatively', async () => {
    const dualPredecessor: WorkflowCompletionLedger = {
      key: dualDocument.key,
      version: dualDocument.version,
      contentDigest: digest,
      records: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'parallel', status: 'succeeded' },
      ],
    };
    const dualOutputs: Record<string, unknown> = {
      start: { type: 'pull_request', admitted: true },
      parallel: { branches: ['deep', 'verifier'] },
    };
    const proposedLedger: WorkflowCompletionLedger = {
      ...dualPredecessor,
      records: [...dualPredecessor.records, { nodeId: 'deep', status: 'succeeded' }],
    };
    const request: WorkflowCompletionCommitRequest = {
      tenantId,
      runId,
      versionId,
      expectedLedger: dualPredecessor,
      ledger: proposedLedger,
      outputs: { ...dualOutputs, deep: { findings: [] } },
    };

    // Case 1: sibling won the race instead of the proposed node.
    const siblingInstead: WorkflowCompletionLedger = {
      ...dualPredecessor,
      records: [...dualPredecessor.records, { nodeId: 'verifier', status: 'succeeded' }],
    };
    const insteadOutcome = await reconcileWorkflowCommitReadback({
      selection: dualSelection,
      runId,
      document: dualDocument,
      contentDigest: digest,
      request,
      reader: readerReturning(
        makeSnapshot(siblingInstead, { ...dualOutputs, verifier: { ok: true } }),
      ),
      outputsEqual: isDeepStrictEqual,
    });
    expect(insteadOutcome).toEqual({ kind: 'conflict', reason: 'ledger_mismatch' });

    // Case 2: proposed node committed and a sibling also advanced before readback.
    const laterRevision: WorkflowCompletionLedger = {
      ...proposedLedger,
      records: [...proposedLedger.records, { nodeId: 'verifier', status: 'succeeded' }],
    };
    const laterOutcome = await reconcileWorkflowCommitReadback({
      selection: dualSelection,
      runId,
      document: dualDocument,
      contentDigest: digest,
      request,
      reader: readerReturning(
        makeSnapshot(laterRevision, {
          ...dualOutputs,
          deep: { findings: [] },
          verifier: { ok: true },
        }),
      ),
      outputsEqual: isDeepStrictEqual,
    });
    expect(laterOutcome).toEqual({ kind: 'conflict', reason: 'later_revision' });
  });

  it('distinguishes missing snapshots and reader errors as unavailable without retrying', async () => {
    const proposedLedger: WorkflowCompletionLedger = {
      ...fastPredecessor,
      records: [...fastPredecessor.records, { nodeId: 'route', status: 'succeeded' }],
    };
    const request: WorkflowCompletionCommitRequest = {
      tenantId,
      runId,
      versionId,
      expectedLedger: fastPredecessor,
      ledger: proposedLedger,
      outputs: { ...fastOutputs, route: { route: 'fast' } },
    };

    let missingReads = 0;
    const missing = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request,
      reader: readerReturning(undefined, () => {
        missingReads += 1;
      }),
      outputsEqual: isDeepStrictEqual,
    });
    expect(missing).toEqual({ kind: 'unavailable', reason: 'not_found' });
    expect(missingReads).toBe(1);

    let failedReads = 0;
    const failed = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request,
      reader: {
        async readSnapshot() {
          failedReads += 1;
          throw new Error('storage read failed');
        },
      },
      outputsEqual: isDeepStrictEqual,
    });
    expect(failed).toEqual({ kind: 'unavailable', reason: 'read_failed' });
    expect(failedReads).toBe(1);
  });

  it('rejects mismatched pins and invalid observed ledgers', async () => {
    const proposedLedger: WorkflowCompletionLedger = {
      ...fastPredecessor,
      records: [...fastPredecessor.records, { nodeId: 'route', status: 'succeeded' }],
    };
    const request: WorkflowCompletionCommitRequest = {
      tenantId,
      runId,
      versionId,
      expectedLedger: fastPredecessor,
      ledger: proposedLedger,
      outputs: { ...fastOutputs, route: { route: 'fast' } },
    };

    const wrongDigest = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request,
      reader: readerReturning(
        makeSnapshot({ ...proposedLedger, contentDigest: '2'.repeat(64) }, { ...request.outputs }),
      ),
      outputsEqual: isDeepStrictEqual,
    });
    expect(wrongDigest).toEqual({ kind: 'conflict', reason: 'pin_mismatch' });

    const invalidLedger = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request,
      reader: readerReturning(
        makeSnapshot(
          {
            ...fastPredecessor,
            records: [{ nodeId: 'finish', status: 'succeeded' }],
          },
          { ...request.outputs },
        ),
      ),
      outputsEqual: isDeepStrictEqual,
    });
    expect(invalidLedger).toEqual({ kind: 'conflict', reason: 'invalid_ledger' });
  });

  it('treats comparator exceptions conservatively as outputs mismatch', async () => {
    const proposedLedger: WorkflowCompletionLedger = {
      ...fastPredecessor,
      records: [...fastPredecessor.records, { nodeId: 'route', status: 'succeeded' }],
    };
    const request: WorkflowCompletionCommitRequest = {
      tenantId,
      runId,
      versionId,
      expectedLedger: fastPredecessor,
      ledger: proposedLedger,
      outputs: { ...fastOutputs, route: { route: 'fast' } },
    };

    const outcome = await reconcileWorkflowCommitReadback({
      selection: fastSelection,
      runId,
      document: fastDocument,
      contentDigest: digest,
      request,
      reader: readerReturning(makeSnapshot(proposedLedger, { ...request.outputs })),
      outputsEqual: () => {
        throw new Error('comparator failed');
      },
    });
    expect(outcome).toEqual({ kind: 'conflict', reason: 'outputs_mismatch' });
  });

  it('refuses invalid caller inputs before reading storage', async () => {
    const proposedLedger: WorkflowCompletionLedger = {
      ...fastPredecessor,
      records: [...fastPredecessor.records, { nodeId: 'route', status: 'succeeded' }],
    };
    let reads = 0;
    const reader = readerReturning(undefined, () => {
      reads += 1;
    });

    await expect(
      reconcileWorkflowCommitReadback({
        selection: fastSelection,
        runId,
        document: fastDocument,
        contentDigest: digest,
        request: {
          tenantId,
          runId: 'other-run',
          versionId,
          expectedLedger: fastPredecessor,
          ledger: proposedLedger,
          outputs: { ...fastOutputs, route: { route: 'fast' } },
        },
        reader,
        outputsEqual: isDeepStrictEqual,
      }),
    ).rejects.toThrow('Commit request binding mismatch');

    await expect(
      reconcileWorkflowCommitReadback({
        selection: fastSelection,
        runId,
        document: fastDocument,
        contentDigest: digest,
        request: {
          tenantId,
          runId,
          versionId,
          expectedLedger: fastPredecessor,
          ledger: {
            ...fastPredecessor,
            records: [...fastPredecessor.records, { nodeId: 'route', status: 'failed' }],
          },
          outputs: { ...fastOutputs, route: { unexpected: true } },
        },
        reader,
        outputsEqual: isDeepStrictEqual,
      }),
    ).rejects.toThrow('Failed completion request must not include node output');

    expect(reads).toBe(0);
  });
});
