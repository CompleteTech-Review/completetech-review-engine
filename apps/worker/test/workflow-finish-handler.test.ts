import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'finish-evidence',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'required-a',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: 'alpha', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'required-b',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: 'beta', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'optional-c',
      type: 'specialist_agent',
      dependsOn: ['start'],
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
const ledger = (records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records,
});
const decision = computeAgentDecision({ findings: [] });
const finishInput = {
  decision,
  requiredSpecialists: ['alpha', 'beta'],
  specialistOutputs: [
    { nodeId: 'required-a', agentId: 'alpha' },
    { nodeId: 'required-b', agentId: 'beta' },
    { nodeId: 'optional-c', agentId: 'gamma', required: false },
  ],
};
const records: WorkflowCompletionLedger['records'] = [
  { nodeId: 'start', status: 'succeeded' },
  { nodeId: 'required-a', status: 'succeeded' },
  { nodeId: 'required-b', status: 'succeeded' },
  { nodeId: 'optional-c', status: 'succeeded' },
];
const dispatch = (outputs: Record<string, unknown>, extra: object = {}) =>
  dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger: ledger(records),
    nodeId: 'finish',
    event: { type: 'pull_request', admitted: true },
    outputs,
    copyOutput: (value) => structuredClone(value),
    ...extra,
  });

describe('opt-in workflow finish evidence', () => {
  it('derives approved state from explicit complete predecessor results', async () => {
    const result = await dispatch(
      {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: 'beta', status: 'completed' },
        'optional-c': { agentId: 'gamma', status: 'skipped' },
      },
      { finish: finishInput },
    );
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { state: 'approved' },
    });
    if (result.kind !== 'executed' || result.outcome !== 'succeeded')
      throw new Error('finish did not execute');
    expect(result.record).toEqual({ nodeId: 'finish', status: 'succeeded' });
    expect(result.output).toMatchObject({
      specialistResults: expect.arrayContaining([
        expect.objectContaining({ agentId: 'alpha', status: 'completed', satisfied: true }),
        expect.objectContaining({ agentId: 'beta', status: 'completed', satisfied: true }),
        expect.objectContaining({
          agentId: 'gamma',
          required: false,
          status: 'skipped',
          blocking: false,
        }),
      ]),
    });
  });

  it('preserves missing required work as incomplete while finish execution succeeds', async () => {
    const result = await dispatch(
      {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: 'beta', status: 'completed' },
        'optional-c': { agentId: 'gamma', status: 'skipped' },
      },
      {
        finish: {
          ...finishInput,
          specialistOutputs: [finishInput.specialistOutputs[0]!, finishInput.specialistOutputs[2]!],
        },
      },
    );
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { state: 'incomplete' },
    });
  });

  it.each([
    ['skipped', 'incomplete'],
    ['failed', 'failed'],
  ] as const)(
    'preserves a %s required result while finish execution succeeds',
    async (status, state) => {
      const result = await dispatch(
        {
          'required-a': { agentId: 'alpha', status: 'completed' },
          'required-b': { agentId: 'beta', status },
          'optional-c': { agentId: 'gamma', status: 'skipped' },
        },
        { finish: finishInput },
      );
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded', output: { state } });
    },
  );

  it('does not infer specialist completion from successful ledger records', async () => {
    const result = await dispatch(
      {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: 'beta', status: 'completed' },
        'optional-c': { agentId: 'gamma', status: 'completed' },
      },
      { finish: { ...finishInput, specialistOutputs: [] } },
    );
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { state: 'incomplete' },
    });
  });

  it('rejects identity mismatch and duplicate result mappings before finish records success', async () => {
    await expect(
      dispatch(
        {
          'required-a': { agentId: 'beta', status: 'completed' },
          'required-b': { agentId: 'beta', status: 'completed' },
          'optional-c': { agentId: 'gamma', status: 'skipped' },
        },
        { finish: finishInput },
      ),
    ).rejects.toThrow();
    await expect(
      dispatch(
        {
          'required-a': { agentId: 'alpha', status: 'completed' },
          'required-b': { agentId: 'beta', status: 'completed' },
          'optional-c': { agentId: 'gamma', status: 'completed' },
        },
        {
          finish: {
            ...finishInput,
            specialistOutputs: [
              ...finishInput.specialistOutputs,
              { nodeId: 'required-a', agentId: 'delta' },
            ],
          },
        },
      ),
    ).rejects.toThrow();
  });

  it('runs only once when replay receives the successful finish record', async () => {
    const result = await dispatch(
      {
        'required-a': { agentId: 'alpha', status: 'completed' },
        'required-b': { agentId: 'beta', status: 'completed' },
        'optional-c': { agentId: 'gamma', status: 'skipped' },
      },
      { finish: finishInput },
    );
    if (result.kind !== 'executed') throw new Error('finish did not execute');
    const copyOutput = vi.fn((value: unknown) => structuredClone(value));
    const replay = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: ledger([...records, result.record]),
      nodeId: 'finish',
      event: { type: 'pull_request', admitted: true },
      outputs: {},
      copyOutput,
      finish: finishInput,
    });
    expect(replay).toEqual({ kind: 'already_completed', nodeId: 'finish' });
    expect(copyOutput).not.toHaveBeenCalled();
  });

  it('prevents finish when a direct predecessor failed', async () => {
    await expect(
      dispatchWorkflowNode({
        document,
        contentDigest: digest,
        ledger: ledger([
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'required-a', status: 'failed' },
          { nodeId: 'required-b', status: 'succeeded' },
          { nodeId: 'optional-c', status: 'succeeded' },
        ]),
        nodeId: 'finish',
        event: { type: 'pull_request', admitted: true },
        outputs: {},
        copyOutput: (value) => structuredClone(value),
        finish: finishInput,
      }),
    ).rejects.toThrow();
  });
});
