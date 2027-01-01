import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  WorkflowDocumentSchema,
  type Finding,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import type { WorkflowFinishInput } from '../src/workflow-node-dispatch.js';
import {
  dispatchWorkflowNodeWithObservation,
  type WorkflowStageObservation,
} from '../src/workflow-stage-observations.js';

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'finish-stage-observations',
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

const digest = 'c'.repeat(64);
const run = { tenantId: 'tenant-finish', runId: 'run-finish-01' };
const event = { type: 'pull_request' as const, admitted: true as const };
const ledger = (records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger => ({
  key: document.key,
  version: document.version,
  contentDigest: digest,
  records,
});
const predecessorRecords: WorkflowCompletionLedger['records'] = [
  { nodeId: 'start', status: 'succeeded' },
  { nodeId: 'required-a', status: 'succeeded' },
  { nodeId: 'required-b', status: 'succeeded' },
  { nodeId: 'optional-c', status: 'succeeded' },
];
const copyOutput = (value: unknown): unknown => deserialize(serialize(value));

const baseSpecialistOutputs: WorkflowFinishInput['specialistOutputs'] = [
  { nodeId: 'required-a', agentId: 'alpha' },
  { nodeId: 'required-b', agentId: 'beta' },
  { nodeId: 'optional-c', agentId: 'gamma', required: false },
];

const completeOutputs = {
  'required-a': { agentId: 'alpha', status: 'completed' },
  'required-b': { agentId: 'beta', status: 'completed' },
  'optional-c': { agentId: 'gamma', status: 'skipped' },
};

const blockingFinding: Finding = {
  id: 'finding-sentinel-id',
  fingerprint: 'fingerprint-sentinel-value',
  agentId: 'alpha',
  title: 'Sentinel blocking defect title',
  body: 'Private finding body with sensitive explanation details.',
  severity: 'high',
  evidenceLevel: 'static_tool',
  confidence: 0.95,
  file: 'src/private/target.ts',
  line: 42,
  status: 'open',
  headSha: 'd'.repeat(40),
};

const tickClock = (...times: number[]) => {
  let index = 0;
  return () => {
    const value = times[index];
    index += 1;
    if (value === undefined) throw new Error('clock exhausted');
    return value;
  };
};

function expectDocumentedObservationShape(
  observation: WorkflowStageObservation | undefined,
  expected: { startedAt: number; finishedAt: number; status: 'succeeded' | 'failed' },
): WorkflowStageObservation {
  expect(observation).toBeDefined();
  if (!observation) throw new Error('expected observation');

  expect(Object.keys(observation).sort()).toEqual([
    'finishedAt',
    'node',
    'run',
    'startedAt',
    'status',
    'workflow',
  ]);
  expect(Object.keys(observation.run).sort()).toEqual(['runId', 'tenantId']);
  expect(Object.keys(observation.workflow).sort()).toEqual(['contentDigest', 'key', 'version']);
  expect(Object.keys(observation.node).sort()).toEqual(['id', 'type']);

  expect(observation).toEqual({
    run,
    workflow: { key: document.key, version: document.version, contentDigest: digest },
    node: { id: 'finish', type: 'finish' },
    startedAt: expected.startedAt,
    finishedAt: expected.finishedAt,
    status: expected.status,
  });

  return observation;
}

describe('finish stage observations', () => {
  it('records succeeded execution for a completed passing finish', async () => {
    const observed = await dispatchWorkflowNodeWithObservation(
      {
        document,
        contentDigest: digest,
        ledger: ledger(predecessorRecords),
        nodeId: 'finish',
        event,
        outputs: completeOutputs,
        copyOutput,
        finish: {
          decision: computeAgentDecision({ findings: [] }),
          requiredSpecialists: ['alpha', 'beta'],
          specialistOutputs: baseSpecialistOutputs,
        },
      },
      run,
      tickClock(100, 105),
    );

    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'finish', status: 'succeeded' },
      output: { state: 'approved', blocking: false },
    });
    if (observed.result.kind !== 'executed') throw new Error('finish did not execute');
    const observation = expectDocumentedObservationShape(observed.observation, {
      startedAt: 100,
      finishedAt: 105,
      status: 'succeeded',
    });
    expect(observation.status).toBe(observed.result.record.status);
  });

  it('records succeeded execution while product state is changes_requested without leaking finding content', async () => {
    const observed = await dispatchWorkflowNodeWithObservation(
      {
        document,
        contentDigest: digest,
        ledger: ledger(predecessorRecords),
        nodeId: 'finish',
        event,
        outputs: completeOutputs,
        copyOutput,
        finish: {
          decision: computeAgentDecision({ findings: [blockingFinding] }),
          requiredSpecialists: ['alpha', 'beta'],
          specialistOutputs: baseSpecialistOutputs,
        },
      },
      run,
      tickClock(200, 208),
    );

    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'finish', status: 'succeeded' },
      output: { state: 'changes_requested', blocking: true },
    });
    if (observed.result.kind !== 'executed') throw new Error('finish did not execute');
    const observation = expectDocumentedObservationShape(observed.observation, {
      startedAt: 200,
      finishedAt: 208,
      status: 'succeeded',
    });
    expect(observation.status).toBe(observed.result.record.status);

    const serialized = JSON.stringify(observation);
    for (const secret of [
      blockingFinding.id,
      blockingFinding.fingerprint,
      blockingFinding.title,
      blockingFinding.body,
      blockingFinding.file,
      blockingFinding.headSha,
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('records succeeded execution while missing required specialist evidence produces incomplete state', async () => {
    const observed = await dispatchWorkflowNodeWithObservation(
      {
        document,
        contentDigest: digest,
        ledger: ledger(predecessorRecords),
        nodeId: 'finish',
        event,
        outputs: completeOutputs,
        copyOutput,
        finish: {
          decision: computeAgentDecision({ findings: [] }),
          requiredSpecialists: ['alpha', 'beta'],
          specialistOutputs: [baseSpecialistOutputs[0]!, baseSpecialistOutputs[2]!],
        },
      },
      run,
      tickClock(300, 304),
    );

    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'finish', status: 'succeeded' },
      output: { state: 'incomplete', blocking: true, requiresHuman: true },
    });
    if (observed.result.kind !== 'executed') throw new Error('finish did not execute');
    const observation = expectDocumentedObservationShape(observed.observation, {
      startedAt: 300,
      finishedAt: 304,
      status: 'succeeded',
    });
    expect(observation.status).toBe(observed.result.record.status);
  });

  it('records succeeded execution while a failed required specialist produces failed product state', async () => {
    const observed = await dispatchWorkflowNodeWithObservation(
      {
        document,
        contentDigest: digest,
        ledger: ledger(predecessorRecords),
        nodeId: 'finish',
        event,
        outputs: {
          ...completeOutputs,
          'required-b': { agentId: 'beta', status: 'failed' },
        },
        copyOutput,
        finish: {
          decision: computeAgentDecision({ findings: [] }),
          requiredSpecialists: ['alpha', 'beta'],
          specialistOutputs: baseSpecialistOutputs,
        },
      },
      run,
      tickClock(350, 355),
    );

    expect(observed.result).toMatchObject({
      kind: 'executed',
      outcome: 'succeeded',
      record: { nodeId: 'finish', status: 'succeeded' },
      output: { state: 'failed', blocking: true },
    });
    if (observed.result.kind !== 'executed') throw new Error('finish did not execute');
    const observation = expectDocumentedObservationShape(observed.observation, {
      startedAt: 350,
      finishedAt: 355,
      status: 'succeeded',
    });
    expect(observation.status).toBe(observed.result.record.status);
  });

  it('rejects an invalid specialist mapping without returning an observation', async () => {
    await expect(
      dispatchWorkflowNodeWithObservation(
        {
          document,
          contentDigest: digest,
          ledger: ledger(predecessorRecords),
          nodeId: 'finish',
          event,
          outputs: {
            ...completeOutputs,
            'required-a': { agentId: 'beta', status: 'completed' },
            'required-b': { agentId: 'alpha', status: 'completed' },
          },
          copyOutput,
          finish: {
            decision: computeAgentDecision({ findings: [] }),
            requiredSpecialists: ['alpha', 'beta'],
            specialistOutputs: [
              { nodeId: 'required-a', agentId: 'beta' },
              { nodeId: 'required-b', agentId: 'alpha' },
              { nodeId: 'optional-c', agentId: 'gamma', required: false },
            ],
          },
        },
        run,
        tickClock(400, 405),
      ),
    ).rejects.toThrow('Specialist mapping conflicts with predecessor configuration');
  });

  it('produces no observation or dependency copies when replaying a committed finish', async () => {
    const first = await dispatchWorkflowNodeWithObservation(
      {
        document,
        contentDigest: digest,
        ledger: ledger(predecessorRecords),
        nodeId: 'finish',
        event,
        outputs: completeOutputs,
        copyOutput,
        finish: {
          decision: computeAgentDecision({ findings: [] }),
          requiredSpecialists: ['alpha', 'beta'],
          specialistOutputs: baseSpecialistOutputs,
        },
      },
      run,
      tickClock(500, 502),
    );
    if (first.result.kind !== 'executed') throw new Error('finish did not execute');
    expect(first.observation?.status).toBe('succeeded');

    const replayCopy = vi.fn(copyOutput);
    const replay = await dispatchWorkflowNodeWithObservation(
      {
        document,
        contentDigest: digest,
        ledger: ledger([...predecessorRecords, first.result.record]),
        nodeId: 'finish',
        event,
        outputs: {},
        copyOutput: replayCopy,
        finish: {
          decision: computeAgentDecision({ findings: [] }),
          requiredSpecialists: ['alpha', 'beta'],
          specialistOutputs: baseSpecialistOutputs,
        },
      },
      run,
      tickClock(510),
    );

    expect(replay).toEqual({ result: { kind: 'already_completed', nodeId: 'finish' } });
    expect(replay.observation).toBeUndefined();
    expect(replayCopy).not.toHaveBeenCalled();
  });
});
