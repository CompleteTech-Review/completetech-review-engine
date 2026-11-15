import type { MockWorkerConfiguration } from './mock-execution.js';
import type { ReviewWorkflowInput } from './types.js';

const SHARED_QUEUE = 'completetech-review';
const ROUTE = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** Trusted deployment routing, shared by worker startup and a workflow producer. */
export function reviewWorkerTaskQueue(
  configuration: MockWorkerConfiguration | undefined,
  route: string | undefined,
): string {
  if (!configuration) {
    if (route !== undefined) throw new Error('Invalid review task routing configuration');
    return SHARED_QUEUE;
  }
  if (!route || !ROUTE.test(route)) throw new Error('Invalid review task routing configuration');
  return `${SHARED_QUEUE}-mock-${configuration.tenantId}-${route}`;
}

/** Use only with trusted producer configuration and validated persisted input. */
export function reviewWorkflowTaskQueue(
  configuration: MockWorkerConfiguration,
  route: string,
  input: ReviewWorkflowInput,
): string {
  if (input.tenantId !== configuration.tenantId || !input.persistedRunId) {
    throw new Error('Mock review trusted run binding rejected');
  }
  return reviewWorkerTaskQueue(configuration, route);
}
