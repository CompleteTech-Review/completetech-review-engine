import { describe, expect, it } from 'vitest';
import { prepareReview } from '../src/activities.js';
import { readMockWorkerConfiguration } from '../src/mock-execution.js';
import { reviewWorkerTaskQueue, reviewWorkflowTaskQueue } from '../src/task-routing.js';

const tenantA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const tenantB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const run = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
function configuration(tenantId: string) {
  return readMockWorkerConfiguration({
    CTR_REVIEW_EXECUTION_MODE: 'mock',
    CTR_MOCK_TENANT_DATABASE_URL: 'postgres://user:password@localhost/database',
    CTR_MOCK_TENANT_ID: tenantId,
  })!;
}
const input = (tenantId: string) => ({
  tenantId,
  persistedRunId: run,
  repository: 'owner/repo',
  pullRequestNumber: 1,
  headSha: 'a'.repeat(40),
});

describe('trusted workflow and worker queue composition', () => {
  it('routes producer and worker together, separate from other tenants and unconfigured workers', async () => {
    const a = configuration(tenantA);
    const b = configuration(tenantB);
    const queueA = reviewWorkerTaskQueue(a, 'deployment-1');
    const queueB = reviewWorkerTaskQueue(b, 'deployment-1');
    const unconfigured = reviewWorkerTaskQueue(undefined, undefined);
    expect(new Set([queueA, queueB, unconfigured]).size).toBe(3);
    expect(reviewWorkflowTaskQueue(b, 'deployment-1', input(tenantB))).toBe(queueB);
    expect((await prepareReview(input(tenantB))).persisted?.tenantId).toBe(tenantB);
    expect(() => reviewWorkflowTaskQueue(a, 'deployment-1', input(tenantB))).toThrow(
      'binding rejected',
    );
    expect(() =>
      reviewWorkflowTaskQueue(b, 'deployment-1', {
        tenantId: tenantB,
        repository: 'owner/repo',
        pullRequestNumber: 1,
        headSha: 'a'.repeat(40),
      }),
    ).toThrow('binding rejected');
    expect(reviewWorkerTaskQueue(b, 'deployment-2')).not.toBe(queueB);
  });
  it('requires removal of the routing key as well when disabling mock execution', () => {
    const disabledEnvironment = { CTR_MOCK_TASK_QUEUE_KEY: 'deployment-1' };
    const disabled = readMockWorkerConfiguration(disabledEnvironment);
    expect(disabled).toBeUndefined();
    expect(() =>
      reviewWorkerTaskQueue(disabled, disabledEnvironment.CTR_MOCK_TASK_QUEUE_KEY),
    ).toThrow('routing configuration');
    expect(reviewWorkerTaskQueue(readMockWorkerConfiguration({}), undefined)).toBe(
      'completetech-review',
    );
  });
  it('fails closed for missing, malformed, or misapplied route settings', () => {
    for (const route of [undefined, '', '../invalid', 'UPPER', 'x'.repeat(49)]) {
      expect(() => reviewWorkerTaskQueue(configuration(tenantA), route)).toThrow(
        'routing configuration',
      );
    }
    expect(() => reviewWorkerTaskQueue(undefined, 'deployment-1')).toThrow('routing configuration');
  });
});
