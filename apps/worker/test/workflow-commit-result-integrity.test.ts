import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import {
  commitWorkflowNodeCompletion,
  type WorkflowCompletionCommitPort,
} from '../src/workflow-completion-commit.js';
import {
  dispatchWorkflowNode,
  type WorkflowNodeDispatchResult,
} from '../src/workflow-node-dispatch.js';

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
const ledger: WorkflowCompletionLedger = {
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records: [{ nodeId: 'start', status: 'succeeded' }],
};
const outputs = { start: { type: 'pull_request', admitted: true } };
const copy = (value: unknown) => deserialize(serialize(value));
const makeResult = () =>
  dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger,
    nodeId: 'route',
    event: { type: 'pull_request', admitted: true },
    outputs,
    copyOutput: copy,
    router: () => ({ route: 'fast', nested: { revision: 1 } }),
  });
const commit = (
  result: WorkflowNodeDispatchResult,
  port: WorkflowCompletionCommitPort,
  copyOutput = copy,
) =>
  commitWorkflowNodeCompletion({
    selection,
    runId,
    document,
    contentDigest: digest,
    snapshot: {
      ledger: { tenantId, runId, versionId, ledger },
      outputs: { tenantId, runId, versionId, values: outputs },
    },
    result,
    copyOutput,
    port,
  });
const portWith = (run: WorkflowCompletionCommitPort['compareAndCommit']) => ({
  compareAndCommit: run,
});

describe('workflow completion result integrity', () => {
  it.each([
    { outcome: 'succeeded', status: 'failed' },
    { outcome: 'handler_failed', status: 'succeeded' },
  ] as const)('rejects $outcome with a $status record before copying or writing', async (pair) => {
    const dispatched = await makeResult();
    if (dispatched.kind !== 'executed') throw new Error('Expected executed result');
    const result = {
      ...dispatched,
      outcome: pair.outcome,
      record: { ...dispatched.record, status: pair.status },
    } as WorkflowNodeDispatchResult;
    let copies = 0;
    let writes = 0;
    await expect(
      commit(
        result,
        portWith(async () => {
          writes += 1;
          return 'committed';
        }),
        (value) => {
          copies += 1;
          return copy(value);
        },
      ),
    ).rejects.toThrow('Completion result record does not match its outcome');
    expect(copies).toBe(0);
    expect(writes).toBe(0);
  });

  it('captures identity and outcome before a mutating copy callback', async () => {
    const dispatched = await makeResult();
    if (dispatched.kind !== 'executed') throw new Error('Expected executed result');
    const result = dispatched;
    let firstCopy = true;
    const response = await commit(
      result,
      portWith(async () => 'committed'),
      (value) => {
        if (firstCopy) {
          firstCopy = false;
          result.record.nodeId = 'finish';
          result.outcome = 'handler_failed';
        }
        return copy(value);
      },
    );
    expect(response.kind).toBe('committed');
    if (response.kind !== 'committed') return;
    expect(response.ledger.records.at(-1)).toEqual({ nodeId: 'route', status: 'succeeded' });
    expect(response.outputs.route).toEqual({ route: 'fast', nested: { revision: 1 } });
    expect(Object.hasOwn(response.outputs, 'finish')).toBe(false);
  });

  it('keeps the returned snapshots separate from retained and mutated port arguments', async () => {
    const result = await makeResult();
    let retained: Parameters<WorkflowCompletionCommitPort['compareAndCommit']>[0] | undefined;
    const response = await commit(
      result,
      portWith(async (request) => {
        retained = request;
        return 'committed';
      }),
    );
    expect(response.kind).toBe('committed');
    if (response.kind !== 'committed' || !retained) return;
    retained.ledger.records[1]!.nodeId = 'mutated';
    (retained.outputs.route as { nested: { revision: number } }).nested.revision = 99;
    expect(response.ledger.records.at(-1)).toEqual({ nodeId: 'route', status: 'succeeded' });
    expect((response.outputs.route as { nested: { revision: number } }).nested.revision).toBe(1);
  });

  it('replays a successful output into a dependent node', async () => {
    const result = await makeResult();
    const response = await commit(
      result,
      portWith(async () => 'committed'),
    );
    expect(response.kind).toBe('committed');
    if (response.kind !== 'committed') return;
    const dependent = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: response.ledger,
      nodeId: 'targeted-review',
      event: { type: 'pull_request', admitted: true },
      outputs: response.outputs,
      copyOutput: copy,
      handlers: { specialist_agent: ({ dependencies }) => ({ seen: dependencies.route }) },
    });
    expect(dependent).toMatchObject({
      kind: 'executed',
      record: { nodeId: 'targeted-review', status: 'succeeded' },
      outcome: 'succeeded',
      output: { seen: { route: 'fast', nested: { revision: 1 } } },
    });
  });

  it('keeps failed node records without creating output', async () => {
    const failed: WorkflowNodeDispatchResult = {
      kind: 'executed',
      record: { nodeId: 'route', status: 'failed' },
      outcome: 'handler_failed',
    };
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
});
