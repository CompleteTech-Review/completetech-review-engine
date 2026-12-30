import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowDocumentSchema,
  replayWorkflowGraph,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import {
  buildSharedPrContext,
  executeWorkflowModelStep,
  type SyntheticTurnExecutor,
  type SyntheticTurnRequest,
} from '@ctr/review';
import { createModelNodeDispatcher } from '../src/model-node-dispatch.js';

const pinnedBinding = {
  tenantId: '00000000-0000-0000-0000-000000000001',
  runId: '00000000-0000-0000-0000-000000000002',
  headSha: 'a'.repeat(40),
};
const model = { provider: 'provider', model: 'model', modelRevision: 'v1' };
const digest = 'b'.repeat(64);
const TURN_DOMAIN = 'ctr-workflow-turn-context-v1\n';
const turnConfig = {
  ...model,
  context: 'fresh',
  timeoutMs: 1000,
  maxOutputTokens: 20,
  maxCostMicrousd: 50,
};
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'handoff-byte-boundary-replay',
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
    { id: 'unrelated', type: 'model_turn', dependsOn: ['start'], config: turnConfig },
    { id: 'finish', type: 'finish', dependsOn: ['continued', 'sibling', 'unrelated'], config: {} },
  ],
});
const event = { type: 'pull_request' as const, admitted: true as const };

const freshMarker = 'fresh-hand\noff "quoted"\n日本語🚀café';
const siblingMarker = 'sibling-private\n"secret"\nβeta✨';
const continuedMarker = 'continued-ok\n"done"\n✓';
const unrelatedMarker = 'unrelated-fresh\n"isolated"\nλ';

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

function expectedContinuedEnvelope(baseEncodedContext: string, content: string) {
  return `${TURN_DOMAIN}${JSON.stringify({
    formatVersion: 1,
    mode: 'continued',
    base: baseEncodedContext,
    transcript: [{ role: 'assistant', content }],
  })}`;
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

function createDispatcher(
  base: ReturnType<typeof realSharedContext>,
  execute: SyntheticTurnExecutor,
  budgetBytes: number,
) {
  return createModelNodeDispatcher({
    binding: pinnedBinding,
    base,
    budgetBytes,
    deadline: Date.now() + 5000,
    execute,
    maxStoreBytes: 100000,
    initial: [{ binding: pinnedBinding, nodeId: 'start', content: 'source' }],
  });
}

async function runDeferredSiblings(
  subject: ReturnType<typeof createDispatcher>,
  requests: Record<string, SyntheticTurnRequest>,
  pending: Record<string, (result: unknown) => void>,
  order: 'fresh-first' | 'sibling-first',
) {
  const start: WorkflowCompletionLedger['records'][number] = {
    nodeId: 'start',
    status: 'succeeded',
  };
  const freshPending = subject.dispatch(input('fresh', [start]));
  const siblingPending = subject.dispatch(input('sibling', [start]));
  await vi.waitFor(() => expect(Object.keys(requests).sort()).toEqual(['fresh', 'sibling']));

  const markerFor = (nodeId: string) => (nodeId === 'fresh' ? freshMarker : siblingMarker);
  const complete = (nodeId: string) =>
    pending[nodeId]!({
      binding: requests[nodeId]!.binding,
      nodeId,
      model: requests[nodeId]!.model,
      output: markerFor(nodeId),
      outputTokens: 1,
      costMicrousd: 1,
    });

  const first = order === 'fresh-first' ? 'fresh' : 'sibling';
  const second = first === 'fresh' ? 'sibling' : 'fresh';
  complete(first);
  const firstResult = await (first === 'fresh' ? freshPending : siblingPending);
  complete(second);
  const secondResult = await (second === 'fresh' ? freshPending : siblingPending);

  expect(firstResult).toMatchObject({
    kind: 'executed',
    outcome: 'succeeded',
    record: { nodeId: first, status: 'succeeded' },
  });
  expect(secondResult).toMatchObject({
    kind: 'executed',
    outcome: 'succeeded',
    record: { nodeId: second, status: 'succeeded' },
  });
  if (firstResult.kind !== 'executed' || secondResult.kind !== 'executed') {
    throw Error('missing sibling completion');
  }

  for (const nodeId of ['fresh', 'sibling']) {
    expect(requests[nodeId]!.binding).toEqual(pinnedBinding);
    expect(requests[nodeId]!.context.encodedContext).toContain('ctr-shared-pr-context-v1');
    expect(requests[nodeId]!.context.encodedContext).not.toContain(
      JSON.stringify(freshMarker).slice(1, -1),
    );
    expect(requests[nodeId]!.context.encodedContext).not.toContain(
      JSON.stringify(siblingMarker).slice(1, -1),
    );
  }
  expect(subject.read('fresh')?.content).toBe(freshMarker);
  expect(subject.read('sibling')?.content).toBe(siblingMarker);

  return [start, firstResult.record, secondResult.record] as WorkflowCompletionLedger['records'];
}

function makeDeferredExecutor(
  requests: Record<string, SyntheticTurnRequest>,
  pending: Record<string, (result: unknown) => void>,
): SyntheticTurnExecutor {
  return (request) =>
    new Promise((resolve) => {
      requests[request.nodeId] = request;
      if (request.nodeId === 'continued') {
        resolve({
          binding: request.binding,
          nodeId: request.nodeId,
          model: request.model,
          output: continuedMarker,
          outputTokens: 1,
          costMicrousd: 1,
        });
      } else if (request.nodeId === 'unrelated') {
        resolve({
          binding: request.binding,
          nodeId: request.nodeId,
          model: request.model,
          output: unrelatedMarker,
          outputTokens: 1,
          costMicrousd: 1,
        });
      } else {
        pending[request.nodeId] = resolve;
      }
    });
}

describe('handoff byte boundary replay', () => {
  const base = realSharedContext();
  const expectedEnvelope = expectedContinuedEnvelope(base.encodedContext, freshMarker);
  const exactBudgetBytes = Buffer.byteLength(expectedEnvelope, 'utf8');

  it('independently counts UTF-8 multibyte, escaped quote, and newline bytes', async () => {
    const unescapedBytes = Buffer.byteLength(
      `${TURN_DOMAIN}{"formatVersion":1,"mode":"continued","base":"${base.encodedContext}","transcript":[{"role":"assistant","content":"${freshMarker}"}]}`,
      'utf8',
    );
    expect(exactBudgetBytes).toBeGreaterThan(expectedEnvelope.length);
    expect(exactBudgetBytes).toBeGreaterThan(unescapedBytes);

    const continuedNode = document.nodes.find((node) => node.id === 'continued')!;
    const captured: SyntheticTurnRequest[] = [];
    const exactOutcome = await executeWorkflowModelStep(
      {
        node: continuedNode,
        binding: pinnedBinding,
        base,
        prior: {
          binding: pinnedBinding,
          turnId: 'fresh',
          model,
          transcript: [{ role: 'assistant', content: freshMarker }],
        },
        budgetBytes: exactBudgetBytes,
        deadline: Date.now() + 5000,
      },
      async (request) => {
        captured.push(request);
        return {
          binding: request.binding,
          nodeId: request.nodeId,
          model: request.model,
          output: continuedMarker,
          outputTokens: 1,
          costMicrousd: 1,
        };
      },
    );
    expect(exactOutcome.status).toBe('completed');
    expect(captured).toHaveLength(1);
    expect(captured[0]!.context.byteLength).toBe(exactBudgetBytes);
    expect(captured[0]!.context.encodedContext).toBe(expectedEnvelope);

    const shortExecute = vi.fn(async (request: SyntheticTurnRequest) => ({
      binding: request.binding,
      nodeId: request.nodeId,
      model: request.model,
      output: continuedMarker,
      outputTokens: 1,
      costMicrousd: 1,
    }));
    await expect(
      executeWorkflowModelStep(
        {
          node: continuedNode,
          binding: pinnedBinding,
          base,
          prior: {
            binding: pinnedBinding,
            turnId: 'fresh',
            model,
            transcript: [{ role: 'assistant', content: freshMarker }],
          },
          budgetBytes: exactBudgetBytes - 1,
          deadline: Date.now() + 5000,
        },
        shortExecute,
      ),
    ).rejects.toThrow('budget_exceeded');
    expect(shortExecute).not.toHaveBeenCalled();
  });

  it.each(['fresh-first', 'sibling-first'] as const)(
    'allows continued dispatch at exact serialized UTF-8 byte fit (%s)',
    async (order) => {
      const pending: Record<string, (result: unknown) => void> = {};
      const requests: Record<string, SyntheticTurnRequest> = {};
      const subject = createDispatcher(
        base,
        makeDeferredExecutor(requests, pending),
        exactBudgetBytes,
      );
      const records = await runDeferredSiblings(subject, requests, pending, order);

      const continued = await subject.dispatch(input('continued', records));
      expect(continued).toMatchObject({
        kind: 'executed',
        outcome: 'succeeded',
        record: { nodeId: 'continued', status: 'succeeded' },
      });
      if (continued.kind !== 'executed') throw Error('missing continued completion');

      const captured = requests.continued!;
      expect(captured).toBeDefined();
      expect(captured.binding).toEqual(pinnedBinding);
      expect(captured.context.byteLength).toBe(exactBudgetBytes);
      expect(Buffer.byteLength(captured.context.encodedContext, 'utf8')).toBe(exactBudgetBytes);
      expect(captured.context.encodedContext).toBe(expectedEnvelope);

      const payload = JSON.parse(captured.context.encodedContext.slice(TURN_DOMAIN.length));
      expect(payload).toEqual({
        formatVersion: 1,
        mode: 'continued',
        base: base.encodedContext,
        transcript: [{ role: 'assistant', content: freshMarker }],
      });
      expect(captured.context.encodedContext).not.toContain(
        JSON.stringify(siblingMarker).slice(1, -1),
      );
      expect(subject.read('continued')?.content).toBe(continuedMarker);

      const unrelated = await subject.dispatch(input('unrelated', [...records, continued.record]));
      expect(unrelated).toMatchObject({
        kind: 'executed',
        outcome: 'succeeded',
        record: { nodeId: 'unrelated', status: 'succeeded' },
      });
      if (unrelated.kind !== 'executed') throw Error('missing unrelated completion');
      expect(requests.unrelated!.context.encodedContext).not.toContain(
        JSON.stringify(freshMarker).slice(1, -1),
      );
      expect(requests.unrelated!.context.encodedContext).not.toContain(
        JSON.stringify(siblingMarker).slice(1, -1),
      );
      expect(subject.read('unrelated')?.content).toBe(unrelatedMarker);

      const ledger = {
        key: document.key,
        version: document.version,
        contentDigest: digest,
        records: [...records, continued.record, unrelated.record],
      };
      expect(replayWorkflowGraph(document, digest, ledger).ready).toEqual(['finish']);
    },
  );

  it.each(['fresh-first', 'sibling-first'] as const)(
    'rejects one-byte-short continued dispatch without calling executor or saving output (%s)',
    async (order) => {
      const pending: Record<string, (result: unknown) => void> = {};
      const requests: Record<string, SyntheticTurnRequest> = {};
      const subject = createDispatcher(
        base,
        makeDeferredExecutor(requests, pending),
        exactBudgetBytes - 1,
      );
      const records = await runDeferredSiblings(subject, requests, pending, order);

      const continued = await subject.dispatch(input('continued', records));
      expect(continued).toMatchObject({
        kind: 'executed',
        outcome: 'handler_failed',
        record: { nodeId: 'continued', status: 'failed' },
      });
      if (continued.kind !== 'executed') throw Error('missing continued failure record');

      expect(requests.continued).toBeUndefined();
      expect(Object.keys(requests).sort()).toEqual(['fresh', 'sibling']);
      expect(subject.read('continued')).toBeUndefined();
      expect(subject.read('fresh')?.content).toBe(freshMarker);
      expect(subject.read('sibling')?.content).toBe(siblingMarker);

      const unrelated = await subject.dispatch(input('unrelated', [...records, continued.record]));
      expect(unrelated).toMatchObject({
        kind: 'executed',
        outcome: 'succeeded',
        record: { nodeId: 'unrelated', status: 'succeeded' },
      });
      if (unrelated.kind !== 'executed') throw Error('missing unrelated completion');
      expect(requests.unrelated!.binding).toEqual(pinnedBinding);
      expect(requests.unrelated!.context.byteLength).toBeLessThanOrEqual(exactBudgetBytes - 1);
      expect(requests.unrelated!.context.encodedContext).not.toContain(
        JSON.stringify(freshMarker).slice(1, -1),
      );
      expect(requests.unrelated!.context.encodedContext).not.toContain(
        JSON.stringify(siblingMarker).slice(1, -1),
      );
      expect(subject.read('unrelated')?.content).toBe(unrelatedMarker);

      const ledger = {
        key: document.key,
        version: document.version,
        contentDigest: digest,
        records: [...records, continued.record, unrelated.record],
      };
      expect(replayWorkflowGraph(document, digest, ledger).ready).toEqual([]);
    },
  );
});
