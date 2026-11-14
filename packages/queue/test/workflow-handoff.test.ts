import { describe, expect, it } from 'vitest';
import { workflowHandoffDigest, workflowHandoffInput } from '../src/workflow-handoff.js';

describe('queued-mock-v1 handoff contract', () => {
  it('preserves the canonical input and digest shared with the future durable store', () => {
    const input = workflowHandoffInput({
      tenantId: '22222222-2222-4222-8222-222222222222',
      runId: '33333333-3333-4333-8333-333333333333',
      snapshotId: '44444444-4444-4444-8444-444444444444',
      headSha: 'a'.repeat(40),
      contentHash: 'b'.repeat(64),
      repository: 'owned/repository',
      pullNumber: 7,
      namespace: 'reference',
      orchestratorQueue: 'reference-orchestration-v1',
      agentQueue: 'reference-agents-v1',
    });
    expect(Object.keys(input)).toEqual([
      'contractVersion',
      'tenantId',
      'repository',
      'pullRequestNumber',
      'headSha',
      'persistedRunId',
      'snapshotId',
      'contentHash',
      'agentTaskQueue',
    ]);
    expect(workflowHandoffDigest(input)).toBe(
      '8ff35b8190ec25a96f3adef3da48915e0d10d722fc015435c07b25fa3ad7df7b',
    );
  });
});
