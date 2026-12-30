import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import type { SyntheticTurnExecutor } from '@ctr/review';
import { createModelNodeDispatcher } from '../src/model-node-dispatch.js';
import type { WorkflowFinishInput } from '../src/workflow-node-dispatch.js';

const binding = { tenantId: 'tenant', runId: 'run', headSha: 'a'.repeat(40) };
const model = { provider: 'provider', model: 'model', modelRevision: 'v1' };
const encodedContext = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const base = {
  formatVersion: 1,
  encodedContext,
  byteLength: Buffer.byteLength(encodedContext),
  contextHash: createHash('sha256').update(encodedContext).digest('hex'),
};
const turnConfig = {
  ...model,
  context: 'fresh',
  timeoutMs: 1000,
  maxOutputTokens: 20,
  maxCostMicrousd: 50,
};
const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'model-dispatch-finish',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'trim',
      type: 'context_transform',
      dependsOn: ['start'],
      config: { transform: 'truncate', maxCharacters: 4 },
    },
    { id: 'turn', type: 'model_turn', dependsOn: ['trim'], config: turnConfig },
    {
      id: 'required-a',
      type: 'specialist_agent',
      dependsOn: ['turn'],
      config: { agent: 'alpha', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'required-b',
      type: 'specialist_agent',
      dependsOn: ['turn'],
      config: { agent: 'beta', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'optional-c',
      type: 'specialist_agent',
      dependsOn: ['turn'],
      config: { agent: 'gamma', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: ['required-a', 'required-b', 'optional-c'],
      config: {},
    },
  ],
});
const digest = 'a'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
const rawStartContent = 'RAW_SECRET_START_CONTEXT';
const decision = computeAgentDecision({ findings: [] });
const finishInput: WorkflowFinishInput = {
  decision,
  requiredSpecialists: ['alpha', 'beta'],
  specialistOutputs: [
    { nodeId: 'required-a', agentId: 'alpha' },
    { nodeId: 'required-b', agentId: 'beta' },
    { nodeId: 'optional-c', agentId: 'gamma', required: false },
  ],
};

function makeLedger(records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger {
  return {
    key: document.key,
    version: document.version,
    contentDigest: digest,
    records,
  };
}

function makeExecutor() {
  return vi.fn(
    async (request: {
      binding: typeof binding;
      nodeId: string;
      model: typeof model;
      context: { encodedContext: string };
    }) => ({
      binding: request.binding,
      nodeId: request.nodeId,
      model: request.model,
      output: `model-answer-${request.nodeId}`,
      outputTokens: 1,
      costMicrousd: 1,
    }),
  );
}

function setup(execute: SyntheticTurnExecutor) {
  return createModelNodeDispatcher({
    binding,
    base,
    budgetBytes: 10000,
    deadline: Date.now() + 5000,
    execute,
    maxStoreBytes: 100000,
    initial: [{ binding, nodeId: 'start', content: rawStartContent }],
  });
}

async function runUpstream(
  dispatcher: ReturnType<typeof setup>,
  specialistResults: Record<
    'required-a' | 'required-b' | 'optional-c',
    { agentId: string; status: string }
  >,
) {
  const entries: WorkflowCompletionLedger['records'] = [{ nodeId: 'start', status: 'succeeded' }];
  const outputs: Record<string, unknown> = { start: { type: 'pull_request', admitted: true } };

  const handlers = {
    specialist_agent: ({ node }: { node: { id: string } }) =>
      specialistResults[node.id as keyof typeof specialistResults],
  };

  for (const nodeId of ['trim', 'turn', 'required-a', 'required-b', 'optional-c'] as const) {
    const result = await dispatcher.dispatch({
      document,
      contentDigest: digest,
      ledger: makeLedger(entries),
      nodeId,
      event,
      outputs,
      copyOutput: structuredClone,
      handlers,
    });
    if (result.kind !== 'executed' || result.outcome !== 'succeeded') {
      throw new Error(`Expected ${nodeId} to succeed`);
    }
    entries.push(result.record);
    outputs[nodeId] = result.output;
  }

  return { entries, outputs };
}

describe('model node dispatcher opt-in finish forwarding', () => {
  it('derives approved state for a complete roster after synthetic model and specialist work', async () => {
    const execute = makeExecutor();
    const dispatcher = setup(execute);
    const { entries, outputs } = await runUpstream(dispatcher, {
      'required-a': { agentId: 'alpha', status: 'completed' },
      'required-b': { agentId: 'beta', status: 'completed' },
      'optional-c': { agentId: 'gamma', status: 'skipped' },
    });

    const handlers = { finish: vi.fn(() => 'ordinary-handler-output') };
    const result = await dispatcher.dispatch({
      document,
      contentDigest: digest,
      ledger: makeLedger(entries),
      nodeId: 'finish',
      event,
      outputs,
      copyOutput: structuredClone,
      handlers,
      finish: finishInput,
    });

    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'finish', status: 'succeeded' },
      output: { state: 'approved' },
    });
    expect(handlers.finish).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    const modelRequest = execute.mock.calls[0]![0];
    expect(JSON.stringify(modelRequest)).not.toContain(rawStartContent);
    expect(JSON.stringify(modelRequest)).not.toContain('"decision"');
    expect(JSON.stringify(modelRequest)).not.toContain('requiredSpecialists');
    expect(JSON.stringify(modelRequest)).not.toContain('specialistOutputs');
  });

  it('keeps product state incomplete when a required roster member is missing', async () => {
    const execute = makeExecutor();
    const dispatcher = setup(execute);
    const { entries, outputs } = await runUpstream(dispatcher, {
      'required-a': { agentId: 'alpha', status: 'completed' },
      'required-b': { agentId: 'beta', status: 'completed' },
      'optional-c': { agentId: 'gamma', status: 'skipped' },
    });

    const result = await dispatcher.dispatch({
      document,
      contentDigest: digest,
      ledger: makeLedger(entries),
      nodeId: 'finish',
      event,
      outputs,
      copyOutput: structuredClone,
      finish: {
        ...finishInput,
        specialistOutputs: [finishInput.specialistOutputs[0]!, finishInput.specialistOutputs[2]!],
      },
    });

    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'finish', status: 'succeeded' },
      output: { state: 'incomplete' },
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('keeps product state failed when a required specialist fails while finish node execution succeeds', async () => {
    const execute = makeExecutor();
    const dispatcher = setup(execute);
    const { entries, outputs } = await runUpstream(dispatcher, {
      'required-a': { agentId: 'alpha', status: 'completed' },
      'required-b': { agentId: 'beta', status: 'failed' },
      'optional-c': { agentId: 'gamma', status: 'skipped' },
    });

    const result = await dispatcher.dispatch({
      document,
      contentDigest: digest,
      ledger: makeLedger(entries),
      nodeId: 'finish',
      event,
      outputs,
      copyOutput: structuredClone,
      finish: finishInput,
    });

    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'finish', status: 'succeeded' },
      output: { state: 'failed' },
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('rejects a specialist identity mismatch without invoking the model executor or claiming finish', async () => {
    const execute = makeExecutor();
    const dispatcher = setup(execute);
    const { entries, outputs } = await runUpstream(dispatcher, {
      'required-a': { agentId: 'beta', status: 'completed' },
      'required-b': { agentId: 'beta', status: 'completed' },
      'optional-c': { agentId: 'gamma', status: 'skipped' },
    });

    await expect(
      dispatcher.dispatch({
        document,
        contentDigest: digest,
        ledger: makeLedger(entries),
        nodeId: 'finish',
        event,
        outputs,
        copyOutput: structuredClone,
        finish: finishInput,
      }),
    ).rejects.toThrow('Specialist result identity or status mismatch');
    expect(execute).toHaveBeenCalledTimes(1);

    // Retry with valid outputs is still allowed because the failed mismatch was not marked terminal.
    const corrected = await dispatcher.dispatch({
      document,
      contentDigest: digest,
      ledger: makeLedger(entries),
      nodeId: 'finish',
      event,
      outputs: {
        ...outputs,
        'required-a': { agentId: 'alpha', status: 'completed' },
      },
      copyOutput: structuredClone,
      finish: finishInput,
    });
    expect(corrected).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'finish', status: 'succeeded' },
      output: { state: 'approved' },
    });
  });

  it('preserves the ordinary finish handler path when no finish input is provided', async () => {
    const execute = makeExecutor();
    const dispatcher = setup(execute);
    const { entries, outputs } = await runUpstream(dispatcher, {
      'required-a': { agentId: 'alpha', status: 'completed' },
      'required-b': { agentId: 'beta', status: 'completed' },
      'optional-c': { agentId: 'gamma', status: 'skipped' },
    });

    const handlers = { finish: vi.fn(() => 'ordinary-handler-output') };
    const result = await dispatcher.dispatch({
      document,
      contentDigest: digest,
      ledger: makeLedger(entries),
      nodeId: 'finish',
      event,
      outputs,
      copyOutput: structuredClone,
      handlers,
    });

    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'finish', status: 'succeeded' },
      output: 'ordinary-handler-output',
    });
    expect(handlers.finish).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('prevents replay from executing a completed finish twice on the same and fresh dispatchers', async () => {
    const execute = makeExecutor();
    const dispatcher = setup(execute);
    const { entries, outputs } = await runUpstream(dispatcher, {
      'required-a': { agentId: 'alpha', status: 'completed' },
      'required-b': { agentId: 'beta', status: 'completed' },
      'optional-c': { agentId: 'gamma', status: 'skipped' },
    });

    const first = await dispatcher.dispatch({
      document,
      contentDigest: digest,
      ledger: makeLedger(entries),
      nodeId: 'finish',
      event,
      outputs,
      copyOutput: structuredClone,
      finish: finishInput,
    });
    if (first.kind !== 'executed') throw new Error('Expected finish to execute');

    const copyOutput = vi.fn(structuredClone);
    await expect(
      dispatcher.dispatch({
        document,
        contentDigest: digest,
        ledger: makeLedger([...entries, first.record]),
        nodeId: 'finish',
        event,
        outputs,
        copyOutput,
        finish: finishInput,
      }),
    ).rejects.toThrow('node_claimed');
    expect(copyOutput).not.toHaveBeenCalled();

    const replayExecute = makeExecutor();
    const replayedDispatcher = setup(replayExecute);
    const replay = await replayedDispatcher.dispatch({
      document,
      contentDigest: digest,
      ledger: makeLedger([...entries, first.record]),
      nodeId: 'finish',
      event,
      outputs: {},
      copyOutput,
      finish: finishInput,
    });
    expect(replay).toEqual({ kind: 'already_completed', nodeId: 'finish' });
    expect(copyOutput).not.toHaveBeenCalled();
    expect(replayExecute).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
