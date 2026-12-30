import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, type Finding, type WorkflowCompletionLedger } from '@ctr/core';
import { createConsensusNodeHandler } from '../src/consensus-node-handler.js';
import { dispatchWorkflowNode } from '../src/workflow-node-dispatch.js';

const digest = 'c'.repeat(64);
const finding: Finding = {
  id: 'critical-finding',
  fingerprint: 'unsafe-default',
  agentId: 'agent-a',
  title: 'Unsafe default',
  body: 'A reproduced fixture exposes an unsafe default.',
  severity: 'blocker',
  evidenceLevel: 'test_reproduced',
  confidence: 1,
  file: 'src/config.ts',
  line: 3,
  status: 'open',
  headSha: 'a'.repeat(40),
};
const policy = {
  minimumEvidenceLevel: 'static_tool' as const,
  minimumSeverity: 'high' as const,
  minimumConfidence: 0.7,
};

function setup(strategy: 'all' | 'majority' = 'majority') {
  const document = WorkflowDocumentSchema.parse({
    schemaVersion: 1,
    key: 'consensus-handler',
    version: 1,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      ...['vote-c', 'vote-a', 'vote-b'].map((id) => ({
        id,
        type: 'specialist_agent',
        dependsOn: ['start'],
        config: { agent: id, manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
      })),
      {
        id: 'consensus',
        type: 'consensus',
        dependsOn: ['vote-c', 'vote-a', 'vote-b'],
        config: { strategy },
      },
      { id: 'finish', type: 'finish', dependsOn: ['consensus'], config: {} },
    ],
  });
  const records: WorkflowCompletionLedger['records'] = [
    { nodeId: 'start', status: 'succeeded' },
    { nodeId: 'vote-a', status: 'succeeded' },
    { nodeId: 'vote-b', status: 'succeeded' },
    { nodeId: 'vote-c', status: 'succeeded' },
  ];
  const dispatch = (
    outputs: Record<string, unknown>,
    roster = [
      { predecessorId: 'vote-a', agentId: 'agent-a' },
      { predecessorId: 'vote-b', agentId: 'agent-b' },
      { predecessorId: 'vote-c', agentId: 'agent-c' },
    ],
  ) =>
    dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: { key: document.key, version: document.version, contentDigest: digest, records },
      nodeId: 'consensus',
      event: { type: 'pull_request', admitted: true },
      outputs,
      copyOutput: structuredClone,
      handlers: {
        consensus: createConsensusNodeHandler({ roster, finding, policy }),
      },
    });
  return { document, records, dispatch };
}

const vote = (agentId: string, value: 'agree' | 'disagree' | 'abstain') => ({
  agentId,
  findingId: finding.id,
  vote: value,
});
const outputs = {
  'vote-a': vote('agent-a', 'agree'),
  'vote-b': vote('agent-b', 'agree'),
  'vote-c': vote('agent-c', 'disagree'),
};

describe('consensus node handler through dispatch', () => {
  it.each(['all', 'majority'] as const)(
    'evaluates the pinned %s strategy with reordered roster',
    async (strategy) => {
      const { dispatch } = setup(strategy);
      const result = await dispatch(outputs, [
        { predecessorId: 'vote-c', agentId: 'agent-c' },
        { predecessorId: 'vote-b', agentId: 'agent-b' },
        { predecessorId: 'vote-a', agentId: 'agent-a' },
      ]);
      expect(result).toMatchObject({ kind: 'executed', outcome: 'succeeded' });
      if (result.kind !== 'executed' || result.outcome !== 'succeeded')
        throw new Error('dispatch failed');
      expect(result.output).toMatchObject({
        outcome: strategy === 'majority' ? 'accepted' : 'unresolved',
        counts: { agree: 2, disagree: 1, abstain: 0, total: 3 },
        reproducedBlocker: true,
        decision: { blocking: true },
      });
    },
  );

  it('preserves missing votes and abstentions for evaluator semantics', async () => {
    const { dispatch } = setup('majority');
    const result = await dispatch({
      'vote-a': vote('agent-a', 'agree'),
      'vote-b': undefined,
      'vote-c': vote('agent-c', 'abstain'),
    });
    expect(result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: {
        outcome: 'unresolved',
        counts: { agree: 1, disagree: 0, abstain: 1, total: 2 },
        missingPredecessors: ['vote-b'],
      },
    });
  });

  it('rejects duplicate voter claims as a bounded handler failure', async () => {
    const { dispatch } = setup();
    const result = await dispatch(outputs, [
      { predecessorId: 'vote-a', agentId: 'same-agent' },
      { predecessorId: 'vote-b', agentId: 'same-agent' },
      { predecessorId: 'vote-c', agentId: 'agent-c' },
    ]);
    expect(result).toEqual({
      kind: 'executed',
      record: { nodeId: 'consensus', status: 'failed' },
      outcome: 'handler_failed',
    });
  });

  it('bounds malformed output failures and skips completed ledger replays', async () => {
    const { dispatch, document, records } = setup();
    expect(await dispatch({ ...outputs, 'vote-a': { nope: true } })).toMatchObject({
      kind: 'executed',
      record: { status: 'failed' },
      outcome: 'handler_failed',
    });
    const handler = vi.fn(
      createConsensusNodeHandler({
        roster: [
          { predecessorId: 'vote-a', agentId: 'agent-a' },
          { predecessorId: 'vote-b', agentId: 'agent-b' },
          { predecessorId: 'vote-c', agentId: 'agent-c' },
        ],
        finding,
        policy,
      }),
    );
    const replay = await dispatchWorkflowNode({
      document,
      contentDigest: digest,
      ledger: {
        key: document.key,
        version: document.version,
        contentDigest: digest,
        records: [...records, { nodeId: 'consensus', status: 'succeeded' }],
      },
      nodeId: 'consensus',
      event: { type: 'pull_request', admitted: true },
      outputs,
      copyOutput: structuredClone,
      handlers: { consensus: handler },
    });
    expect(replay).toEqual({ kind: 'already_completed', nodeId: 'consensus' });
    expect(handler).not.toHaveBeenCalled();
  });
});
