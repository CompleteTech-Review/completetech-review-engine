import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema, type WorkflowCompletionLedger } from '@ctr/core';
import type { SyntheticTurnExecutor } from '@ctr/review';
import { createModelNodeDispatcher } from '../src/model-node-dispatch.js';

const binding = { tenantId: 'tenant', runId: 'run', headSha: 'a'.repeat(40) };
const model = { provider: 'provider', model: 'model', modelRevision: 'revision-1' };
const baseText = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const base = {
  formatVersion: 1,
  encodedContext: baseText,
  byteLength: Buffer.byteLength(baseText),
  contextHash: createHash('sha256').update(baseText).digest('hex'),
};
const config = {
  ...model,
  context: 'fresh',
  timeoutMs: 1000,
  maxOutputTokens: 20,
  maxCostMicrousd: 50,
};
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'continued-turn-restore-parity',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'turn-1', type: 'model_turn', dependsOn: ['start'], config },
    {
      id: 'turn-2',
      type: 'model_turn',
      dependsOn: ['turn-1'],
      config: { ...config, context: 'continued' },
    },
    {
      id: 'turn-3',
      type: 'model_turn',
      dependsOn: ['turn-2'],
      config: { ...config, context: 'continued' },
    },
    { id: 'fresh-sibling', type: 'model_turn', dependsOn: ['start'], config },
    { id: 'finish', type: 'finish', dependsOn: ['turn-3', 'fresh-sibling'], config: {} },
  ],
});
const digest = 'b'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
type Material = NonNullable<Parameters<typeof createModelNodeDispatcher>[0]['initial']>[number];

function makeDispatcher(execute: SyntheticTurnExecutor, initial: Material[]) {
  return createModelNodeDispatcher({
    binding,
    base,
    budgetBytes: 100_000,
    deadline: Date.now() + 5000,
    execute,
    maxStoreBytes: 1_000_000,
    initial,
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
      records.filter((record) => record.status === 'succeeded').map(({ nodeId }) => [nodeId, {}]),
    ),
    copyOutput: structuredClone,
  };
}

function recordingExecutor(contexts: Map<string, string>): SyntheticTurnExecutor {
  return async (request) => {
    contexts.set(request.nodeId, request.context.encodedContext);
    return {
      binding: request.binding,
      nodeId: request.nodeId,
      model: request.model,
      output: `same-output:${request.nodeId}`,
      outputTokens: 3,
      costMicrousd: 7,
    };
  };
}

async function run(restartAtEveryBoundary: boolean) {
  const contexts = new Map<string, string>();
  let restored: Material[] = [{ binding, nodeId: 'start', content: 'source' }];
  let dispatcher = makeDispatcher(recordingExecutor(contexts), restored);
  const records: WorkflowCompletionLedger['records'] = [{ nodeId: 'start', status: 'succeeded' }];
  const results = new Map<string, unknown>();
  for (const nodeId of ['turn-1', 'turn-2', 'turn-3', 'fresh-sibling']) {
    if (restartAtEveryBoundary) {
      restored = ['start', 'turn-1', 'turn-2', 'turn-3'].flatMap((id) => {
        const material = dispatcher.read(id);
        return material ? [material] : [];
      });
      dispatcher = makeDispatcher(recordingExecutor(contexts), restored);
    }
    const result = await dispatcher.dispatch(input(nodeId, records));
    expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
    if (result.kind !== 'executed' || result.outcome !== 'succeeded')
      throw new Error('dispatch did not succeed');
    records.push(result.record);
    results.set(nodeId, result.output);
  }
  return {
    contexts: Object.fromEntries(contexts),
    materials: Object.fromEntries(
      ['turn-1', 'turn-2', 'turn-3', 'fresh-sibling'].map((id) => [id, dispatcher.read(id)]),
    ),
    outputs: Object.fromEntries(results),
    records,
  };
}

describe('continued turn restore parity', () => {
  it('matches uninterrupted contexts, transcript order and metadata across every restart boundary', async () => {
    const uninterrupted = await run(false);
    const restored = await run(true);
    expect(restored).toStrictEqual(uninterrupted);

    const turn2 = JSON.parse(
      restored.contexts['turn-2']!.slice('ctr-workflow-turn-context-v1\n'.length),
    ) as { transcript: { content: string }[] };
    const turn3 = JSON.parse(
      restored.contexts['turn-3']!.slice('ctr-workflow-turn-context-v1\n'.length),
    ) as { transcript: { content: string }[] };
    expect(turn2.transcript.map(({ content }) => content)).toEqual(['same-output:turn-1']);
    expect(turn3.transcript.map(({ content }) => content)).toEqual([
      'same-output:turn-1',
      'same-output:turn-2',
    ]);
    expect(restored.materials['turn-3']).toMatchObject({
      content: 'same-output:turn-3',
      model,
      transcript: [
        { role: 'assistant', content: 'same-output:turn-1' },
        { role: 'assistant', content: 'same-output:turn-2' },
        { role: 'assistant', content: 'same-output:turn-3' },
      ],
    });
    expect(restored.contexts['fresh-sibling']).not.toContain('same-output:turn-1');
    expect(restored.contexts['fresh-sibling']).not.toContain('same-output:turn-2');
    expect(restored.contexts['fresh-sibling']).not.toContain('same-output:turn-3');
    expect(restored.outputs['turn-3']).toMatchObject({
      status: 'completed',
      nodeId: 'turn-3',
      model,
      outputTokens: 3,
      costMicrousd: 7,
    });
  });

  it('fails closed for a restored model revision mismatch', async () => {
    const execute = recordingExecutor(new Map());
    const dispatcher = makeDispatcher(execute, [
      { binding, nodeId: 'start', content: 'source' },
      {
        binding,
        nodeId: 'turn-1',
        content: 'restored answer',
        model: { ...model, modelRevision: 'older-revision' },
        transcript: [{ role: 'assistant', content: 'same string' }],
      },
    ]);
    const result = await dispatcher.dispatch(
      input('turn-2', [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'turn-1', status: 'succeeded' },
      ]),
    );
    expect(result).toMatchObject({ outcome: 'handler_failed', record: { status: 'failed' } });
    expect(dispatcher.read('turn-2')).toBeUndefined();
  });

  it('does not expose a descendant when restored transcript is at the message limit and storage fails', async () => {
    const transcript = Array.from({ length: 1000 }, (_, index) => ({
      role: index % 2 ? ('assistant' as const) : ('user' as const),
      content: index % 2 ? 'shared text' : 'shared text',
    }));
    const predecessor: Material = {
      binding,
      nodeId: 'turn-2',
      content: 'shared text',
      model,
      transcript,
    };
    const execute = recordingExecutor(new Map());
    const dispatcher = makeDispatcher(execute, [
      { binding, nodeId: 'start', content: 'source' },
      predecessor,
    ]);
    const result = await dispatcher.dispatch(
      input('turn-3', [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'turn-1', status: 'succeeded' },
        { nodeId: 'turn-2', status: 'succeeded' },
      ]),
    );
    expect(result).toMatchObject({ outcome: 'handler_failed', record: { status: 'failed' } });
    expect(dispatcher.read('turn-3')).toBeUndefined();
    expect(dispatcher.read('turn-2')?.transcript).toHaveLength(1000);
  });

  it('keeps equal text from distinct branches attributable only to the selected predecessor', async () => {
    const contexts = new Map<string, string>();
    const dispatcher = makeDispatcher(recordingExecutor(contexts), [
      { binding, nodeId: 'start', content: 'source' },
      {
        binding,
        nodeId: 'turn-1',
        content: 'branch collision',
        model,
        transcript: [{ role: 'assistant', content: 'branch collision' }],
      },
      {
        binding,
        nodeId: 'fresh-sibling',
        content: 'branch collision',
        model,
        transcript: [{ role: 'assistant', content: 'branch collision' }],
      },
    ]);
    const result = await dispatcher.dispatch(
      input('turn-2', [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'turn-1', status: 'succeeded' },
        { nodeId: 'fresh-sibling', status: 'succeeded' },
      ]),
    );
    expect(result).toMatchObject({ outcome: 'succeeded' });
    expect(contexts.get('turn-2')).toContain('branch collision');
    expect(
      JSON.parse(contexts.get('turn-2')!.slice('ctr-workflow-turn-context-v1\n'.length)).transcript,
    ).toEqual([{ role: 'assistant', content: 'branch collision' }]);
  });
});
