import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import { buildSharedPrContext, type SyntheticTurnExecutor } from '@ctr/review';
import { createModelNodeDispatcher } from '../src/model-node-dispatch.js';

const pinnedBinding = {
  tenantId: '00000000-0000-0000-0000-000000000001',
  runId: '00000000-0000-0000-0000-000000000002',
  headSha: 'a'.repeat(40),
};
const model = { provider: 'provider', model: 'model', modelRevision: 'v1' };
const digest = 'b'.repeat(64);
const turnConfig = {
  ...model,
  context: 'fresh',
  timeoutMs: 1000,
  maxOutputTokens: 20,
  maxCostMicrousd: 50,
};
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'isolated-review-handoffs',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fresh', type: 'model_turn', dependsOn: ['start'], config: turnConfig },
    { id: 'sibling', type: 'model_turn', dependsOn: ['start'], config: turnConfig },
    {
      id: 'continued',
      type: 'model_turn',
      dependsOn: ['fresh'],
      config: { ...turnConfig, context: 'continued' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['continued', 'sibling'], config: {} },
  ],
});
const event = { type: 'pull_request' as const, admitted: true as const };

function realSharedContext() {
  const contextBinding = {
    ...pinnedBinding,
    snapshotId: '00000000-0000-0000-0000-000000000003',
    repositoryId: '00000000-0000-0000-0000-000000000004',
    pullNumber: 7,
    app: 'review',
    installationId: '00000000-0000-0000-0000-000000000005',
    githubAppId: 11,
    githubInstallationId: 12,
    githubRepositoryId: 13,
    owner: 'fixture-owner',
    repo: 'fixture-repo',
  };
  const captureDocument = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 12,
    repositoryId: 13,
    owner: contextBinding.owner,
    repo: contextBinding.repo,
    pullNumber: contextBinding.pullNumber,
    headSha: pinnedBinding.headSha,
    baseSha: 'c'.repeat(40),
    mergeBaseSha: 'd'.repeat(40),
    files: [],
    diff: '',
  });
  const section = () => ({
    formatVersion: 1,
    status: 'complete',
    tenantId: contextBinding.tenantId,
    runId: contextBinding.runId,
    snapshotId: contextBinding.snapshotId,
    headSha: pinnedBinding.headSha,
    sourceId: 'offline-fixture',
    sourceDigest: 'e'.repeat(64),
    items: [],
  });
  return buildSharedPrContext({
    binding: contextBinding,
    capture: {
      document: captureDocument,
      contentHash: createHash('sha256').update(captureDocument).digest('hex'),
      tenantId: contextBinding.tenantId,
      runId: contextBinding.runId,
      snapshotId: contextBinding.snapshotId,
      repositoryId: contextBinding.repositoryId,
      pullNumber: contextBinding.pullNumber,
      headSha: pinnedBinding.headSha,
      app: 'review',
      installationId: contextBinding.installationId,
      githubAppId: contextBinding.githubAppId,
    },
    auxiliary: { symbols: section(), requirements: section(), evidence: section() },
    budgetBytes: 10000,
  });
}

function input(nodeId: string, records: WorkflowCompletionLedger['records']) {
  return {
    document,
    contentDigest: digest,
    ledger: { key: document.key, version: document.version, contentDigest: digest, records },
    nodeId,
    event,
    outputs: Object.fromEntries(
      records
        .filter((record) => record.status === 'succeeded')
        .map((record) => [record.nodeId, {}]),
    ),
    copyOutput: structuredClone,
  };
}

function dispatcher(
  execute: SyntheticTurnExecutor,
  overrides: { budgetBytes?: number; initial?: unknown[] } = {},
) {
  return createModelNodeDispatcher({
    binding: pinnedBinding,
    base: realSharedContext(),
    budgetBytes: overrides.budgetBytes ?? 10000,
    deadline: Date.now() + 5000,
    execute,
    maxStoreBytes: 100000,
    initial: (overrides.initial as Parameters<typeof createModelNodeDispatcher>[0]['initial']) ?? [
      { binding: pinnedBinding, nodeId: 'start', content: 'source' },
    ],
  });
}

describe('isolated review handoffs', () => {
  it.each(['fresh-first', 'sibling-first'] as const)(
    'isolates concurrently ready branches for %s completion',
    async (order) => {
      const pending: Record<string, (result: unknown) => void> = {};
      const requests: Record<string, Parameters<SyntheticTurnExecutor>[0]> = {};
      const execute: SyntheticTurnExecutor = (request) =>
        new Promise((resolve) => {
          requests[request.nodeId] = request;
          if (request.nodeId === 'continued') {
            resolve({
              binding: request.binding,
              nodeId: request.nodeId,
              model: request.model,
              output: 'marker-continued',
              outputTokens: 1,
              costMicrousd: 1,
            });
          } else pending[request.nodeId] = resolve;
        });
      const subject = dispatcher(execute);
      const records: WorkflowCompletionLedger['records'] = [
        { nodeId: 'start', status: 'succeeded' },
      ];

      const freshPending = subject.dispatch(input('fresh', records));
      const siblingPending = subject.dispatch(input('sibling', records));
      await vi.waitFor(() => expect(Object.keys(requests).sort()).toEqual(['fresh', 'sibling']));
      const complete = (nodeId: string) =>
        pending[nodeId]!({
          binding: requests[nodeId]!.binding,
          nodeId,
          model: requests[nodeId]!.model,
          output: `marker-${nodeId}`,
          outputTokens: 1,
          costMicrousd: 1,
        });
      const first = order === 'fresh-first' ? 'fresh' : 'sibling';
      const second = first === 'fresh' ? 'sibling' : 'fresh';
      complete(first);
      const firstResult = await (first === 'fresh' ? freshPending : siblingPending);
      complete(second);
      const secondResult = await (second === 'fresh' ? freshPending : siblingPending);
      expect(firstResult).toMatchObject({ outcome: 'succeeded' });
      expect(secondResult).toMatchObject({ outcome: 'succeeded' });

      for (const nodeId of ['fresh', 'sibling']) {
        expect(requests[nodeId]!.binding).toEqual(pinnedBinding);
        expect(requests[nodeId]!.context.encodedContext).toContain('ctr-shared-pr-context-v1');
        expect(requests[nodeId]!.context.encodedContext).not.toContain('marker-fresh');
        expect(requests[nodeId]!.context.encodedContext).not.toContain('marker-sibling');
      }
      expect(subject.read('fresh')?.content).toBe('marker-fresh');
      expect(subject.read('sibling')?.content).toBe('marker-sibling');

      if (firstResult.kind !== 'executed' || secondResult.kind !== 'executed')
        throw Error('missing branch completion');
      const continued = await subject.dispatch(
        input('continued', [records[0]!, firstResult.record, secondResult.record]),
      );
      expect(continued).toMatchObject({ outcome: 'succeeded' });
      expect(requests.continued!.binding).toEqual(pinnedBinding);
      expect(requests.continued!.context.encodedContext).toContain('marker-fresh');
      expect(requests.continued!.context.encodedContext).not.toContain('marker-sibling');
    },
  );

  it('refuses failed and over-budget predecessors before an extra executor call', async () => {
    const failedExecute = vi.fn(async () => {
      throw new Error('synthetic failure');
    });
    const failedDispatcher = dispatcher(failedExecute);
    const start = { nodeId: 'start', status: 'succeeded' as const };
    const failed = await failedDispatcher.dispatch(input('fresh', [start]));
    expect(failed).toMatchObject({ outcome: 'handler_failed' });
    if (failed.kind !== 'executed') throw Error('missing failed record');
    await expect(
      failedDispatcher.dispatch(input('continued', [start, failed.record])),
    ).rejects.toThrow('not ready');
    expect(failedExecute).toHaveBeenCalledTimes(1);

    const execute = vi.fn(async (request: Parameters<SyntheticTurnExecutor>[0]) => ({
      binding: request.binding,
      nodeId: request.nodeId,
      model: request.model,
      output: 'unexpected',
      outputTokens: 1,
      costMicrousd: 1,
    }));
    const oversized = dispatcher(execute, {
      budgetBytes: 1000,
      initial: [
        {
          binding: pinnedBinding,
          nodeId: 'fresh',
          content: 'restored output',
          model,
          transcript: [{ role: 'assistant', content: 'history-marker-'.repeat(200) }],
        },
      ],
    });
    const result = await oversized.dispatch(
      input('continued', [start, { nodeId: 'fresh', status: 'succeeded' }]),
    );
    expect(result).toMatchObject({ outcome: 'handler_failed' });
    expect(execute).not.toHaveBeenCalled();
    expect(oversized.read('continued')).toBeUndefined();
  });
});
