import {
  assertLocalFixtureDatabase,
  DEVELOPER_FIXTURE_TENANT_ID,
  openReviewExecutionStore,
  type MockExecutionConfiguration,
  type ReviewExecutionReceipt,
  type TenantDatabase,
  type ObservedExecutionBinding,
  type createMockAgentBinding,
} from '@ctr/db';
import type { ExecutionOutcome, RuntimeMeasurements } from '@ctr/observability';
import { MOCK_AGENT } from '@ctr/review';
import type { createLocalSharedContext } from './shared-context.js';
import type { createReviewInstructions } from './review-instructions.js';
import { executeMockStageSequence, type MockStageResult } from './mock-stage.js';
import {
  beginSafeExecution,
  classifyExecutionError,
  classifyExecutionReceipt,
} from './runtime-telemetry.js';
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
  if (
    tenantId === DEVELOPER_FIXTURE_TENANT_ID &&
    environment['BILLING_MODE'] !== undefined &&
    environment['BILLING_MODE'] !== '' &&
    environment['BILLING_MODE'] !== 'disabled'
  ) {
    throw new Error('Invalid explicit mock review configuration');
  }
  const timeoutMs = Number(timeoutValue);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs > 10000) {
    throw new Error('Invalid explicit mock review configuration');
  }
  // Validate URL without echoing credentials through a native parser error.
  try {
    if (tenantId === DEVELOPER_FIXTURE_TENANT_ID)
      assertLocalFixtureDatabase(connectionString, environment);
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

/** Project a validated store receipt without treating execution termination as approval. */
export function projectMockReviewReceipt(
  reviewId: string,
  receipt: ReviewExecutionReceipt,
): ReviewWorkflowResult {
  const { status, decision } = receipt.outcome;
  const terminationReason = {
    failed: 'execution_failed',
    cancelled: 'execution_cancelled',
    timed_out: 'execution_timed_out',
    incomplete: 'execution_incomplete',
  } as const;
  return {
    reviewId,
    headSha: receipt.headSha,
    status,
    ...(status === 'completed'
      ? { decision }
      : { decision: 'incomplete' as const, reason: terminationReason[status] }),
    evidenceDigest: receipt.evidenceDigest,
    persistedRunId: receipt.runId,
    replayed: receipt.replayed,
  };
}

/** A fixed tenant per worker is operator authority; queue messages cannot choose another tenant. */
export function createMockReviewExecutor(
  configuration: MockWorkerConfiguration,
  database: TenantDatabase,
  sharedContext?: ReturnType<typeof createLocalSharedContext>,
  observed?: ReturnType<typeof createMockAgentBinding>,
  instructions?: ReturnType<typeof createReviewInstructions>,
  telemetry?: RuntimeMeasurements,
): MockReviewExecutor {
  const binding: ObservedExecutionBinding | undefined = observed && {
    bind: (queries, input) => observed.bind(queries, { ...input, executedAgent: MOCK_AGENT }),
    verify: (queries, input) => observed.verify(queries, { ...input, executedAgent: MOCK_AGENT }),
  };
  const store = openReviewExecutionStore(database, binding);
  // Copy trusted startup values; mutable caller objects cannot retarget later requests.
  const tenantId = configuration.tenantId;
  const execution = Object.freeze({
    ...configuration.execution,
    configurationVersion: observed ? ('mock-observed-v1' as const) : ('mock-v1' as const),
  });
  if (execution.repositoryConfig !== undefined || (instructions && (!sharedContext || observed)))
    throw new Error('Invalid mock instruction profile');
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
      const measurement = beginSafeExecution(telemetry);
      let executionOutcome: ExecutionOutcome = 'failed';
      try {
        let artifact: Awaited<ReturnType<NonNullable<typeof sharedContext>['load']>> | undefined;
        let policy: Awaited<ReturnType<NonNullable<typeof instructions>['load']>> | undefined;
        if (sharedContext) {
          // Loading also checks capture authority. Failure here remains retryable: it
          // cannot safely be turned into a terminal receipt before that check succeeds.
          const contextStop = new AbortController();
          const contextSignal = signal
            ? AbortSignal.any([signal, contextStop.signal])
            : contextStop.signal;
          contextSignal.throwIfAborted();
          let timer: ReturnType<typeof setTimeout> | undefined;
          let onAbort: (() => void) | undefined;
          try {
            const stopped = new Promise<never>((_resolve, reject) => {
              onAbort = () => reject(contextSignal.reason);
              contextSignal.addEventListener('abort', onAbort, { once: true });
              timer = setTimeout(
                () => contextStop.abort(new Error('Shared context load timed out')),
                execution.timeoutMs,
              );
            });
            artifact = await Promise.race([
              sharedContext.load(tenantId, persisted.runId, headSha, contextSignal),
              stopped,
            ]);
            contextSignal.throwIfAborted();
            if (instructions) {
              policy = await Promise.race([
                instructions.load(
                  {
                    tenantId,
                    runId: persisted.runId,
                    expectedHeadSha: headSha,
                    expectedRepository: persisted.repository,
                    expectedPullRequestNumber: persisted.pullRequestNumber,
                  },
                  contextSignal,
                ),
                stopped,
              ]);
              contextSignal.throwIfAborted();
              if (!policy) throw new Error('Review instructions unavailable');
              policy = Object.freeze({ ...policy });
            }
          } finally {
            if (timer) clearTimeout(timer);
            if (onAbort) contextSignal.removeEventListener('abort', onAbort);
            contextStop.abort();
          }
        }
        const contextFiles = artifact
          ? (
              JSON.parse(artifact.encodedContext.slice('ctr-shared-pr-context-v1\n'.length)) as {
                headFiles: Array<{
                  filename: string;
                  availability: string;
                  content: string | null;
                }>;
              }
            ).headFiles
              .filter((file) => file.availability === 'head-only')
              .map((file) => ({ path: file.filename, content: file.content }))
          : undefined;
        const stopping = new AbortController();
        const executionSignal = signal
          ? AbortSignal.any([signal, stopping.signal])
          : stopping.signal;
        let ownedStage: Promise<MockStageResult> | undefined;
        let receipt: ReviewExecutionReceipt;
        try {
          receipt = await store.run(
            {
              tenantId,
              runId: persisted.runId,
              expectedHeadSha: headSha,
              expectedRepository: persisted.repository,
              expectedPullRequestNumber: persisted.pullRequestNumber,
              configuration: policy
                ? {
                    ...execution,
                    repositoryConfig: { configId: policy.configId, digest: policy.digest },
                  }
                : execution,
              signal: executionSignal,
            },
            async (snapshot) => {
              if (
                snapshot.repository !== persisted.repository ||
                snapshot.pullRequestNumber !== persisted.pullRequestNumber
              ) {
                throw new Error('Mock review trusted run binding rejected');
              }
              if (
                contextFiles &&
                (contextFiles.length !== snapshot.files.length ||
                  contextFiles.some(
                    (file, index) =>
                      file.path !== snapshot.files[index]?.path ||
                      file.content !== snapshot.files[index]?.content,
                  ))
              ) {
                throw new Error('Mock review shared context capture mismatch');
              }
              ownedStage = executeMockStageSequence(
                {
                  tenantId: snapshot.tenantId,
                  repository: snapshot.repository,
                  pullRequestNumber: snapshot.pullRequestNumber,
                  headSha: snapshot.headSha,
                  ...(policy?.customInstructions === undefined
                    ? {}
                    : { customInstructions: policy.customInstructions }),
                  files: contextFiles ? (contextFiles as typeof snapshot.files) : snapshot.files,
                },
                execution.timeoutMs,
                executionSignal,
                Boolean(observed),
              );
              const stage = await ownedStage;
              return stage.executionStatus === 'completed'
                ? {
                    status: 'completed',
                    decision: stage.decision,
                    result: stage.evidence.result!,
                    publication: stage.evidence.publication!,
                    ...(observed ? { observations: stage.evidence.observations! } : {}),
                  }
                : {
                    status: stage.executionStatus,
                    decision: 'incomplete',
                    result: null,
                    publication: null,
                    ...(observed ? { observations: [] } : {}),
                    reason:
                      stage.executionStatus === 'failed'
                        ? 'execution_failed'
                        : stage.executionStatus === 'cancelled'
                          ? 'execution_cancelled'
                          : 'execution_timed_out',
                  };
            },
          );
        } catch (error) {
          // The checked database intentionally rejects cancellation before its callback
          // settles. Retain and drain our own worker rather than changing that boundary.
          stopping.abort();
          try {
            await ownedStage;
          } catch {
            /* Preserve the sanitized persistence error. */
          }
          throw error;
        } finally {
          // A late callback after an outer database failure cannot start new work.
          stopping.abort();
        }
        executionOutcome = classifyExecutionReceipt(receipt);
        return projectMockReviewReceipt(reviewId, receipt);
      } catch (error) {
        executionOutcome = classifyExecutionError(error, signal);
        throw error;
      } finally {
        measurement.finish(executionOutcome);
      }
    },
  };
}
