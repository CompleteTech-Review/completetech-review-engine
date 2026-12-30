import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import {
  commitWorkflowNodeCompletion,
  type WorkflowCompletionCommitPort,
} from '../src/workflow-completion-commit.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const versionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'run-1';
const digest = '1'.repeat(64);
const selection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: 'fixture-fast',
  expectedDigest: digest,
};
const document = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);
const empty: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};
const snapshot = (
  ledger = empty,
  values: Record<string, unknown> = { start: { type: 'pull_request', admitted: true } },
) => ({
  ledger: { tenantId, runId, versionId, ledger },
  outputs: { tenantId, runId, versionId, values },
});
const copy = (value: unknown) => deserialize(serialize(value));
const dispatch = (
  ledger = empty,
  outputs: Record<string, unknown> = { start: { type: 'pull_request', admitted: true } },
) =>
  dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger,
    nodeId: 'route',
    event: { type: 'pull_request', admitted: true },
    outputs,
    copyOutput: copy,
    router: () => ({ route: 'fast' }),
  });
const portWith = (run: WorkflowCompletionCommitPort['compareAndCommit']) => ({
  compareAndCommit: run,
});
const commit = (
  result: Awaited<ReturnType<typeof dispatchWorkflowNode>>,
  port: WorkflowCompletionCommitPort,
  snap = snapshot(),
) =>
  commitWorkflowNodeCompletion({
    selection,
    runId,
    document,
    contentDigest: digest,
    snapshot: snap,
    result,
    copyOutput: copy,
    port,
  });

describe('commitWorkflowNodeCompletion', () => {
  it('commits a detached successful ledger and matching output map', async () => {
    const result = await dispatch();
    let request: Parameters<WorkflowCompletionCommitPort['compareAndCommit']>[0] | undefined;
    const response = await commit(
      result,
      portWith(async (value) => {
        request = value;
        return 'committed';
      }),
    );
    expect(response.kind).toBe('committed');
    expect(request?.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
    ]);
    expect(request?.outputs).toEqual({
      start: { type: 'pull_request', admitted: true },
      route: { route: 'fast' },
    });
    expect(request?.ledger).not.toBe(empty);
    expect(request?.outputs).not.toBe(snapshot().outputs.values);
  });

  it('retains a failed record without inventing node output', async () => {
    const failed = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: empty,
      nodeId: 'route',
      event: { type: 'pull_request', admitted: true },
      outputs: { start: { type: 'pull_request', admitted: true } },
      copyOutput: copy,
      router: () => {
        throw Error('no');
      },
    });
    const response = await commit(
      failed,
      portWith(async (request) => {
        expect(request.ledger.records.at(-1)).toEqual({ nodeId: 'route', status: 'failed' });
        expect(Object.hasOwn(request.outputs, 'route')).toBe(false);
        return 'committed';
      }),
    );
    expect(response.kind).toBe('committed');
  });

  it('does not write unavailable or already completed results', async () => {
    const unavailable = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: empty,
      nodeId: 'route',
      event: { type: 'pull_request', admitted: true },
      outputs: { start: {} },
      copyOutput: copy,
    });
    const completed = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: empty,
      nodeId: 'start',
      event: { type: 'pull_request', admitted: true },
      outputs: {},
      copyOutput: copy,
    });
    let writes = 0;
    const port = portWith(async () => {
      writes += 1;
      return 'committed';
    });
    expect((await commit(unavailable, port)).kind).toBe('not_committed');
    expect((await commit(completed, port)).kind).toBe('not_committed');
    expect(writes).toBe(0);
  });

  it('rejects uncopyable output before writing', async () => {
    const result = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: empty,
      nodeId: 'route',
      event: { type: 'pull_request', admitted: true },
      outputs: { start: { type: 'pull_request', admitted: true } },
      copyOutput: copy,
      router: () => () => 'uncopyable',
    });
    let writes = 0;
    await expect(
      commit(
        result,
        portWith(async () => {
          writes += 1;
          return 'committed';
        }),
      ),
    ).rejects.toThrow();
    expect(writes).toBe(0);
  });

  it('uses compare and commit to reject concurrent commits from one revision', async () => {
    let stored = empty;
    const port = portWith(async (request) => {
      if (JSON.stringify(request.expectedLedger) !== JSON.stringify(stored)) return 'conflict';
      stored = request.ledger;
      return 'committed';
    });
    const result = await dispatch();
    const outcomes = await Promise.all([commit(result, port), commit(result, port)]);
    expect(outcomes.map((item) => item.kind).sort()).toEqual(['committed', 'conflict']);
    expect(stored.records).toHaveLength(2);
  });

  it('returns unknown for uncertain acknowledgment and never retries', async () => {
    const result = await dispatch();
    let writes = 0;
    const response = await commit(
      result,
      portWith(async () => {
        writes += 1;
        throw Error('lost ack');
      }),
    );
    expect(response).toEqual({ kind: 'acknowledgement_unknown' });
    expect(writes).toBe(1);
  });

  it('rejects conflicting pins, bindings, and stale predecessor results before writing', async () => {
    const result = await dispatch();
    let writes = 0;
    const port = portWith(async () => {
      writes += 1;
      return 'committed';
    });
    await expect(
      commit(result, port, {
        ...snapshot(),
        outputs: { ...snapshot().outputs, tenantId: 'foreign' },
      }),
    ).rejects.toThrow();
    await expect(
      commit(
        result,
        port,
        snapshot({ ...empty, records: [{ nodeId: 'route', status: 'succeeded' }] }),
      ),
    ).rejects.toThrow();
    await expect(
      commit(result, port, snapshot({ ...empty, contentDigest: '2'.repeat(64) })),
    ).rejects.toThrow();
    expect(writes).toBe(0);
  });
});
