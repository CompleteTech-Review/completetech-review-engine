import { describe, expect, it } from 'vitest';
import {
  computeAgentDecision,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'finish-specialist-binding',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'alpha-node',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: 'alpha', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'beta-node',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: 'beta', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'optional-node',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: 'gamma', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: ['alpha-node', 'beta-node', 'optional-node'],
      config: {},
    },
  ],
});
const digest = 'b'.repeat(64);
const records: WorkflowCompletionLedger['records'] = [
  { nodeId: 'start', status: 'succeeded' },
  { nodeId: 'alpha-node', status: 'succeeded' },
  { nodeId: 'beta-node', status: 'succeeded' },
  { nodeId: 'optional-node', status: 'succeeded' },
];
const finish = {
  decision: computeAgentDecision({ findings: [] }),
  requiredSpecialists: ['alpha', 'beta'],
  specialistOutputs: [
    { nodeId: 'alpha-node', agentId: 'alpha' },
    { nodeId: 'beta-node', agentId: 'beta' },
    { nodeId: 'optional-node', agentId: 'gamma', required: false },
  ],
};
const dispatch = (outputs: Record<string, unknown>, specialistOutputs = finish.specialistOutputs) =>
  dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger: { key: document.key, version: document.version, contentDigest: digest, records },
    nodeId: 'finish',
    event: { type: 'pull_request', admitted: true },
    outputs,
    copyOutput: (value) => structuredClone(value),
    finish: { ...finish, specialistOutputs },
  });
const outputs = {
  'alpha-node': { agentId: 'alpha', status: 'completed' },
  'beta-node': { agentId: 'beta', status: 'completed' },
  'optional-node': { agentId: 'gamma', status: 'failed' },
};

describe('finish specialist binding', () => {
  it('rejects swapped mappings even when each output agrees with its mapping', async () => {
    await expect(
      dispatch(
        {
          ...outputs,
          'alpha-node': { agentId: 'beta', status: 'completed' },
          'beta-node': { agentId: 'alpha', status: 'completed' },
        },
        [
          { nodeId: 'alpha-node', agentId: 'beta' },
          { nodeId: 'beta-node', agentId: 'alpha' },
          { nodeId: 'optional-node', agentId: 'gamma', required: false },
        ],
      ),
    ).rejects.toThrow('Specialist mapping conflicts with predecessor configuration');
  });

  it('accepts a correctly mapped roster and keeps an optional failed result nonblocking', async () => {
    const result = await dispatch(outputs);
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { state: 'approved' },
    });
  });

  it('keeps an omitted required member incomplete', async () => {
    const result = await dispatch(outputs, [
      finish.specialistOutputs[0]!,
      finish.specialistOutputs[2]!,
    ]);
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { state: 'incomplete' },
    });
  });
});
