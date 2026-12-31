import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import type { PinnedNodeCompletionSnapshot } from '../src/resume-pinned-node.js';
import type { WorkflowCompletionCommitRequest } from '../src/workflow-completion-commit.js';
import {
  runWorkflowSerialReplay,
  type WorkflowSerialReplayStore,
} from '../src/workflow-serial-replay.js';

const originalTenantId = '11111111-1111-4111-8111-111111111111';
const replacementTenantId = '22222222-2222-4222-8222-222222222222';
const originalVersionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const replacementVersionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const runId = 'run-pin-continuity-1';
const digestV1 = '1'.repeat(64);
const copy = (value: unknown): unknown => deserialize(serialize(value));

const fastV1 = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);

function makeSelection(): PinnedWorkflowSelection {
  return {
    tenantId: originalTenantId,
    versionId: originalVersionId,
    templateKey: fastV1.key,
    expectedDigest: digestV1,
  };
}

function makeSnapshot(
  document: WorkflowDocument,
  tenantId: string,
  versionId: string,
  ledgerRecords: WorkflowCompletionLedger['records'] = [],
  values: Record<string, unknown> = {},
): PinnedNodeCompletionSnapshot {
  return {
    ledger: {
      tenantId,
      runId,
      versionId,
      ledger: {
        key: document.key,
        version: document.version,
        contentDigest: digestV1,
        records: copy(ledgerRecords) as WorkflowCompletionLedger['records'],
      },
    },
    outputs: {
      tenantId,
      runId,
      versionId,
      values: copy(values) as Record<string, unknown>,
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('runWorkflowSerialReplay pin continuity', () => {
  it('rejects a replacement-identity snapshot when caller mutates selection and event during initial read', async () => {
    const selection = makeSelection();
    const event = { type: 'pull_request' as const, admitted: true as const };
    const initialRead = createDeferred<PinnedNodeCompletionSnapshot>();
    const readArgs: Array<{ tenantId: string; runId: string; versionId: string }> = [];
    const commits: WorkflowCompletionCommitRequest[] = [];
    const router = vi.fn(() => ({ route: 'should-not-run' }));
    const specialist = vi.fn(() => ({ agentId: 'should-not-run' }));

    const store: WorkflowSerialReplayStore = {
      async readSnapshot(args) {
        readArgs.push({ ...args });
        return initialRead.promise;
      },
      async compareAndCommit(request) {
        commits.push(request);
        return 'committed';
      },
    };

    const runPromise = runWorkflowSerialReplay({
      selection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      router,
      handlers: { specialist_agent: specialist },
    });

    // Wait for initial read to start, then mutate caller-owned objects in place.
    await Promise.resolve();
    expect(readArgs).toEqual([{ tenantId: originalTenantId, runId, versionId: originalVersionId }]);

    selection.tenantId = replacementTenantId;
    selection.versionId = replacementVersionId;
    (event as { type: string; admitted: boolean }).admitted = false;

    initialRead.resolve(makeSnapshot(fastV1, replacementTenantId, replacementVersionId));

    await expect(runPromise).rejects.toThrow('Completion snapshot binding mismatch');
    expect(commits).toHaveLength(0);
    expect(router).not.toHaveBeenCalled();
    expect(specialist).not.toHaveBeenCalled();
  });

  it('completes with the original pinned tenant, version and event when initial snapshot matches original identity', async () => {
    const selection = makeSelection();
    const event = { type: 'pull_request' as const, admitted: true as const };
    const initialRead = createDeferred<PinnedNodeCompletionSnapshot>();
    const readArgs: Array<{ tenantId: string; runId: string; versionId: string }> = [];
    const commits: WorkflowCompletionCommitRequest[] = [];
    let stored = makeSnapshot(fastV1, originalTenantId, originalVersionId);

    const store: WorkflowSerialReplayStore = {
      async readSnapshot(args) {
        readArgs.push({ ...args });
        if (readArgs.length === 1) return initialRead.promise;
        return copy(stored) as PinnedNodeCompletionSnapshot;
      },
      async compareAndCommit(request) {
        commits.push(request);
        stored = {
          ledger: {
            tenantId: request.tenantId,
            runId: request.runId,
            versionId: request.versionId,
            ledger: copy(request.ledger) as WorkflowCompletionLedger,
          },
          outputs: {
            tenantId: request.tenantId,
            runId: request.runId,
            versionId: request.versionId,
            values: copy(request.outputs) as Record<string, unknown>,
          },
        };
        return 'committed';
      },
    };

    const runPromise = runWorkflowSerialReplay({
      selection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      router: ({ preset }) => ({ route: preset }),
      handlers: {
        specialist_agent: ({ node }) => ({ agentId: node.config.agent, ok: true }),
        finish: ({ dependencies }) => ({ done: true, review: dependencies['targeted-review'] }),
      },
    });

    await Promise.resolve();
    selection.tenantId = replacementTenantId;
    selection.versionId = replacementVersionId;
    selection.templateKey = 'other-template';
    selection.expectedDigest = '2'.repeat(64);
    (event as { type: string; admitted: boolean }).type = 'other';
    (event as { type: string; admitted: boolean }).admitted = false;

    initialRead.resolve(makeSnapshot(fastV1, originalTenantId, originalVersionId));
    const result = await runPromise;

    expect(result.reason).toBe('complete');
    expect(result.dispatchedNodeIds).toEqual(['start', 'route', 'targeted-review', 'finish']);
    expect(readArgs).toEqual([{ tenantId: originalTenantId, runId, versionId: originalVersionId }]);
    expect(commits).toHaveLength(4);
    for (const commit of commits) {
      expect(commit.tenantId).toBe(originalTenantId);
      expect(commit.runId).toBe(runId);
      expect(commit.versionId).toBe(originalVersionId);
    }
    expect(result.snapshot.ledger.tenantId).toBe(originalTenantId);
    expect(result.snapshot.ledger.versionId).toBe(originalVersionId);
    expect(result.snapshot.outputs.values.start).toEqual({
      type: 'pull_request',
      admitted: true,
    });
  });

  it('keeps the original pin when selection and event are mutated between nodes', async () => {
    const selection = makeSelection();
    const event = { type: 'pull_request' as const, admitted: true as const };
    const commits: WorkflowCompletionCommitRequest[] = [];
    let stored = makeSnapshot(fastV1, originalTenantId, originalVersionId);

    const store: WorkflowSerialReplayStore = {
      async readSnapshot() {
        return copy(stored) as PinnedNodeCompletionSnapshot;
      },
      async compareAndCommit(request) {
        commits.push(request);
        if (commits.length === 1) {
          selection.tenantId = replacementTenantId;
          selection.versionId = replacementVersionId;
          selection.templateKey = 'mutated-template';
          selection.expectedDigest = '3'.repeat(64);
          (event as { type: string; admitted: boolean }).type = 'mutated';
          (event as { type: string; admitted: boolean }).admitted = false;
        }
        stored = {
          ledger: {
            tenantId: request.tenantId,
            runId: request.runId,
            versionId: request.versionId,
            ledger: copy(request.ledger) as WorkflowCompletionLedger,
          },
          outputs: {
            tenantId: request.tenantId,
            runId: request.runId,
            versionId: request.versionId,
            values: copy(request.outputs) as Record<string, unknown>,
          },
        };
        return 'committed';
      },
    };

    const result = await runWorkflowSerialReplay({
      selection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      router: ({ preset }) => ({ route: preset }),
      handlers: {
        specialist_agent: ({ node }) => ({ agentId: node.config.agent, ok: true }),
        finish: () => ({ done: true }),
      },
    });

    expect(result.reason).toBe('complete');
    expect(commits).toHaveLength(4);
    expect(commits.map((c) => [c.tenantId, c.runId, c.versionId])).toEqual(
      Array(4).fill([originalTenantId, runId, originalVersionId]),
    );
    expect(result.snapshot.outputs.tenantId).toBe(originalTenantId);
    expect(result.snapshot.outputs.versionId).toBe(originalVersionId);
  });

  it('uses original identifiers on recovery read after a conflicting commit and runs no extra handler', async () => {
    const selection = makeSelection();
    const event = { type: 'pull_request' as const, admitted: true as const };
    const readArgs: Array<{ tenantId: string; runId: string; versionId: string }> = [];
    const router = vi.fn(() => ({ route: 'should-not-run' }));
    const authoritative = makeSnapshot(
      fastV1,
      originalTenantId,
      originalVersionId,
      [{ nodeId: 'start', status: 'succeeded' }],
      { start: { type: 'pull_request', admitted: true, winner: 'other-worker' } },
    );

    const store: WorkflowSerialReplayStore = {
      async readSnapshot(args) {
        readArgs.push({ ...args });
        if (readArgs.length === 1) {
          return makeSnapshot(fastV1, originalTenantId, originalVersionId);
        }
        return copy(authoritative) as PinnedNodeCompletionSnapshot;
      },
      async compareAndCommit() {
        selection.tenantId = replacementTenantId;
        selection.versionId = replacementVersionId;
        (event as { type: string; admitted: boolean }).admitted = false;
        return 'conflict';
      },
    };

    const result = await runWorkflowSerialReplay({
      selection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      router,
    });

    expect(result.reason).toBe('commit_conflict');
    expect(result.steps).toBe(1);
    expect(result.dispatchedNodeIds).toEqual(['start']);
    expect(router).not.toHaveBeenCalled();
    expect(readArgs).toEqual([
      { tenantId: originalTenantId, runId, versionId: originalVersionId },
      { tenantId: originalTenantId, runId, versionId: originalVersionId },
    ]);
    expect(result.reconciled?.authoritativeSnapshot.outputs.values.start).toEqual({
      type: 'pull_request',
      admitted: true,
      winner: 'other-worker',
    });
  });

  it('uses original identifiers on recovery read after an uncertain commit outcome and runs no extra handler', async () => {
    const selection = makeSelection();
    const event = { type: 'pull_request' as const, admitted: true as const };
    const readArgs: Array<{ tenantId: string; runId: string; versionId: string }> = [];
    const router = vi.fn(() => ({ route: 'should-not-run' }));
    const authoritative = makeSnapshot(
      fastV1,
      originalTenantId,
      originalVersionId,
      [{ nodeId: 'start', status: 'succeeded' }],
      { start: { type: 'pull_request', admitted: true } },
    );

    const store: WorkflowSerialReplayStore = {
      async readSnapshot(args) {
        readArgs.push({ ...args });
        if (readArgs.length === 1) {
          return makeSnapshot(fastV1, originalTenantId, originalVersionId);
        }
        return copy(authoritative) as PinnedNodeCompletionSnapshot;
      },
      async compareAndCommit() {
        selection.tenantId = replacementTenantId;
        selection.versionId = replacementVersionId;
        (event as { type: string; admitted: boolean }).admitted = false;
        return 'acknowledgement_unknown';
      },
    };

    const result = await runWorkflowSerialReplay({
      selection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      router,
    });

    expect(result.reason).toBe('commit_acknowledgement_unknown');
    expect(result.steps).toBe(1);
    expect(result.dispatchedNodeIds).toEqual(['start']);
    expect(router).not.toHaveBeenCalled();
    expect(readArgs).toEqual([
      { tenantId: originalTenantId, runId, versionId: originalVersionId },
      { tenantId: originalTenantId, runId, versionId: originalVersionId },
    ]);
    expect(result.reconciled?.replay.completed).toEqual(['start']);
    expect(result.reconciled?.replay.ready).toEqual(['route']);
  });
});
