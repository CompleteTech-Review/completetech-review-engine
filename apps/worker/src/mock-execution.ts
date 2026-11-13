import {
  openReviewExecutionStore,
  type MockExecutionConfiguration,
  type ReviewExecutionReceipt,
  type TenantDatabase,
} from '@ctr/db';
import { executeMockStage } from './mock-stage.js';
import type { PreparedReview, ReviewWorkflowResult } from './types.js';
import { reviewIdentity } from './activities.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;

export interface MockWorkerConfiguration {
  readonly tenantId: string;
  readonly connectionString: string;
  readonly schema: string;
  readonly execution: MockExecutionConfiguration;
}

/** Explicit operator configuration, separate from migration credentials and public input. */
export function readMockWorkerConfiguration(
  environment: NodeJS.ProcessEnv,
): MockWorkerConfiguration | undefined {
  const mode = environment['CTR_REVIEW_EXECUTION_MODE'];
  const connectionString = environment['CTR_MOCK_TENANT_DATABASE_URL'];
  const tenantId = environment['CTR_MOCK_TENANT_ID'];
  const schema = environment['CTR_MOCK_DATABASE_SCHEMA'] ?? 'public';
  const timeoutValue = environment['CTR_MOCK_TIMEOUT_MS'] ?? '10000';
  if (
    mode === undefined &&
    connectionString === undefined &&
    tenantId === undefined &&
    environment['CTR_MOCK_DATABASE_SCHEMA'] === undefined &&
    environment['CTR_MOCK_TIMEOUT_MS'] === undefined
  )
    return;
  if (
    mode !== 'mock' ||
    !connectionString ||
    !tenantId ||
    !UUID.test(tenantId) ||
    !SCHEMA.test(schema) ||
    !/^[1-9][0-9]*$/.test(timeoutValue)
  ) {
    throw new Error('Invalid explicit mock review configuration');
  }
  const timeoutMs = Number(timeoutValue);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs > 10000) {
    throw new Error('Invalid explicit mock review configuration');
  }
  // Validate URL without echoing credentials through a native parser error.
  try {
    const url = new URL(connectionString);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) throw 0;
  } catch {
    throw new Error('Invalid explicit mock review configuration');
  }
  return Object.freeze({
    tenantId,
    connectionString,
    schema,
    execution: Object.freeze({
      mode: 'mock',
      configurationVersion: 'mock-v1',
      model: 'ctr-mock/heuristic-v1',
      timeoutMs,
    }),
  });
}

export interface MockReviewExecutor {
  execute(prepared: PreparedReview, signal?: AbortSignal): Promise<ReviewWorkflowResult>;
}

/** A fixed tenant per worker is operator authority; queue messages cannot choose another tenant. */
export function createMockReviewExecutor(
  configuration: MockWorkerConfiguration,
  database: TenantDatabase,
): MockReviewExecutor {
  const store = openReviewExecutionStore(database);
  // Copy trusted startup values; mutable caller objects cannot retarget later requests.
  const tenantId = configuration.tenantId;
  const execution = Object.freeze({ ...configuration.execution });
  return {
    async execute(prepared, signal) {
      const persisted = prepared.persisted ? { ...prepared.persisted } : undefined;
      const reviewId = prepared.reviewId;
      const headSha = prepared.headSha;
      if (
        !persisted ||
        persisted.tenantId !== tenantId ||
        !UUID.test(persisted.runId) ||
        persisted.headSha !== headSha ||
        reviewId !== reviewIdentity(persisted)
      ) {
        throw new Error('Mock review trusted run binding rejected');
      }
      const receipt: ReviewExecutionReceipt = await store.run(
        {
          tenantId,
          runId: persisted.runId,
          expectedHeadSha: headSha,
          expectedRepository: persisted.repository,
          expectedPullRequestNumber: persisted.pullRequestNumber,
          configuration: execution,
          ...(signal ? { signal } : {}),
        },
        async (snapshot) => {
          if (
            snapshot.repository !== persisted.repository ||
            snapshot.pullRequestNumber !== persisted.pullRequestNumber
          ) {
            throw new Error('Mock review trusted run binding rejected');
          }
          const stage = await executeMockStage(
            {
              tenantId: snapshot.tenantId,
              repository: snapshot.repository,
              pullRequestNumber: snapshot.pullRequestNumber,
              headSha: snapshot.headSha,
              files: snapshot.files,
            },
            execution.timeoutMs,
            signal,
          );
          return stage.executionStatus === 'completed'
            ? {
                status: 'completed',
                decision: stage.decision,
                result: stage.evidence.result!,
                publication: stage.evidence.publication!,
              }
            : {
                status: stage.executionStatus,
                decision: 'incomplete',
                result: null,
                publication: null,
                reason:
                  stage.executionStatus === 'failed'
                    ? 'execution_failed'
                    : stage.executionStatus === 'cancelled'
                      ? 'execution_cancelled'
                      : 'execution_timed_out',
              };
        },
      );
      const status = receipt.outcome.status;
      return {
        reviewId,
        headSha: receipt.headSha,
        status,
        ...(status === 'completed' ? {} : { reason: receipt.outcome.reason ?? 'execution_failed' }),
        decision: receipt.outcome.decision,
        evidenceDigest: receipt.evidenceDigest,
        persistedRunId: receipt.runId,
        replayed: receipt.replayed,
      };
    },
  };
}
