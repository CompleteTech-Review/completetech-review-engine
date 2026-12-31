import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema, type Finding, type WorkflowCompletionLedger } from '@ctr/core';
import { createConsensusNodeHandler } from '../src/consensus-node-handler.js';
import { dispatchWorkflowNodeWithObservation } from '../src/workflow-stage-observations.js';
import type { WorkflowNodeDispatchInput } from '../src/workflow-node-dispatch.js';

const digest = 'd'.repeat(64);
const run = { tenantId: 'tenant-fixture', runId: 'run-fixture' };
const finding: Finding = {
  id: 'finding-private-id',
  fingerprint: 'private-fingerprint',
  agentId: 'agent-a',
  title: 'Private finding title',
  body: 'Private finding body with detail',
  severity: 'blocker',
  evidenceLevel: 'test_reproduced',
  confidence: 1,
  file: 'src/private.ts',
  line: 7,
  status: 'open',
  headSha: 'e'.repeat(40),
};
const policy = {
  minimumEvidenceLevel: 'static_tool' as const,
  minimumSeverity: 'high' as const,
  minimumConfidence: 0.7,
};
const roster = [
  { predecessorId: 'vote-a', agentId: 'agent-a' },
  { predecessorId: 'vote-b', agentId: 'agent-b' },
  { predecessorId: 'vote-c', agentId: 'agent-c' },
];
const graph = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'pinned-consensus-observation',
  version: 4,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    ...roster.map(({ predecessorId, agentId }) => ({
      id: predecessorId,
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: agentId, manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    })),
    {
      id: 'consensus-gate',
      type: 'consensus',
      dependsOn: roster.map(({ predecessorId }) => predecessorId),
      config: { strategy: 'majority' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['consensus-gate'], config: {} },
  ],
});
const records: WorkflowCompletionLedger['records'] = [
  { nodeId: 'start', status: 'succeeded' },
  ...roster.map(({ predecessorId }) => ({ nodeId: predecessorId, status: 'succeeded' as const })),
];
const outputs = (
  choices: readonly [
    'agree' | 'disagree' | 'abstain',
    'agree' | 'disagree' | 'abstain',
    'agree' | 'disagree' | 'abstain',
  ],
) =>
  Object.fromEntries(
    roster.map(({ predecessorId, agentId }, index) => [
      predecessorId,
      { agentId, findingId: finding.id, vote: choices[index] },
    ]),
  );
const clock = (...times: number[]) => {
  let index = 0;
  return () => {
    const value = times[index++];
    if (value === undefined) throw new Error('clock exhausted');
    return value;
  };
};
function request(
  votes: Record<string, unknown>,
  handler = createConsensusNodeHandler({ roster, finding, policy }),
): WorkflowNodeDispatchInput {
  return {
    document: graph,
    contentDigest: digest,
    ledger: { key: graph.key, version: graph.version, contentDigest: digest, records },
    nodeId: 'consensus-gate',
    event: { type: 'pull_request', admitted: true },
    outputs: votes,
    copyOutput: structuredClone,
    handlers: { consensus: handler },
  };
}

describe('consensus dispatch observations', () => {
  it.each([
    {
      label: 'accepted majority',
      choices: ['agree', 'agree', 'disagree'] as const,
      expected: 'accepted',
    },
    {
      label: 'unresolved split',
      choices: ['agree', 'disagree', 'disagree'] as const,
      expected: 'unresolved',
    },
    { label: 'abstention', choices: ['agree', 'agree', 'abstain'] as const, expected: 'accepted' },
  ])('observes $label independently of its decision', async ({ choices, expected }) => {
    const observed = await dispatchWorkflowNodeWithObservation(
      request(outputs(choices)),
      run,
      clock(101, 109),
    );
    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'consensus-gate', status: 'succeeded' },
      output: { outcome: expected },
    });
    expect(observed.observation).toEqual({
      run,
      workflow: { key: graph.key, version: graph.version, contentDigest: digest },
      node: { id: 'consensus-gate', type: 'consensus' },
      startedAt: 101,
      finishedAt: 109,
      status: 'succeeded',
    });
    expect(JSON.stringify(observed.observation)).not.toMatch(
      /finding-private|private-fingerprint|Private finding|agent-[abc]|agree|disagree|abstain/,
    );
  });

  it('records execution success when a reproduced blocker remains blocking despite dissent', async () => {
    const observed = await dispatchWorkflowNodeWithObservation(
      request(outputs(['agree', 'agree', 'disagree'])),
      run,
      clock(201, 207),
    );
    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      output: { outcome: 'accepted', reproducedBlocker: true, decision: { blocking: true } },
    });
    expect(observed.observation).toMatchObject({
      startedAt: 201,
      finishedAt: 207,
      status: 'succeeded',
    });
    expect(JSON.stringify(observed.observation)).not.toMatch(
      /finding-private|Private finding|agree|disagree/,
    );
  });

  it('records a bounded handler failure for an authenticated identity mismatch', async () => {
    const badVotes = outputs(['agree', 'agree', 'disagree']);
    badVotes['vote-b'] = { agentId: 'spoofed-agent', findingId: finding.id, vote: 'agree' };
    const observed = await dispatchWorkflowNodeWithObservation(
      request(badVotes),
      run,
      clock(301, 302),
    );
    expect(observed.result).toEqual({
      kind: 'executed',
      record: { nodeId: 'consensus-gate', status: 'failed' },
      outcome: 'handler_failed',
    });
    expect(observed.observation).toEqual({
      run,
      workflow: { key: graph.key, version: graph.version, contentDigest: digest },
      node: { id: 'consensus-gate', type: 'consensus' },
      startedAt: 301,
      finishedAt: 302,
      status: 'failed',
    });
    expect(JSON.stringify(observed)).not.toMatch(
      /spoofed-agent|finding-private|Private finding|agree|disagree/,
    );
  });

  it('emits no observation for replay or an unavailable handler', async () => {
    const replay = await dispatchWorkflowNodeWithObservation(
      {
        ...request(outputs(['agree', 'agree', 'disagree'])),
        ledger: {
          key: graph.key,
          version: graph.version,
          contentDigest: digest,
          records: [...records, { nodeId: 'consensus-gate', status: 'succeeded' }],
        },
      },
      run,
      clock(401),
    );
    expect(replay).toEqual({ result: { kind: 'already_completed', nodeId: 'consensus-gate' } });

    const unavailable = await dispatchWorkflowNodeWithObservation(
      {
        ...request(outputs(['agree', 'agree', 'disagree'])),
        handlers: {},
      },
      run,
      clock(402),
    );
    expect(unavailable).toEqual({
      result: { kind: 'unavailable', nodeId: 'consensus-gate', nodeType: 'consensus' },
    });
  });
});
