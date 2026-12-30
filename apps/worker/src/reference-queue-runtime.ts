import {
  openTenantDatabase,
  openWorkflowConsumerRouting,
  openWorkflowHandoffStore,
  type TenantDatabase,
  type ConsumerRouting,
} from '@ctr/db';
import { readReviewReadiness } from '@ctr/github-app';
import { createLocalQueue } from '@ctr/queue';
import { createSnapshotAdmissionService } from './admit-snapshot.js';
import { createQueueOrchestrator } from './queue-orchestrator.js';
import { readReferenceConfiguration } from './reference-configuration.js';
import { createPlannerQueueDispatch } from './planner-queue-dispatch.js';
import { openTemporalHandoff } from './temporal-handoff.js';
import { resolveWorkerDatabaseReferences } from './database-references.js';

interface ReferenceRuntimePorts {
  readonly openDatabase: typeof openTenantDatabase;
  readonly openRouting: typeof openWorkflowConsumerRouting;
  readonly readReviewReadiness: typeof readReviewReadiness;
  readonly createAdmission: typeof createSnapshotAdmissionService;
  readonly createQueue: typeof createLocalQueue;
  readonly openTemporal: typeof openTemporalHandoff;
}

/** Source-only seam for controlled external transports; the public runtime fixes every adapter. */
export async function openReferenceQueueRuntimeInternal(
  environment: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
  operation: 'consume' | 'cancel',
  ports: ReferenceRuntimePorts,
) {
  const resolved = await resolveWorkerDatabaseReferences(environment, [
    'CTR_SNAPSHOT_TENANT_DATABASE_URL',
    'CTR_QUEUE_METADATA_DATABASE_URL',
  ]);
  const config = readReferenceConfiguration(resolved);
  const plannerEndpoint =
    operation === 'consume' ? environment['CTR_QUEUE_SYNTHETIC_PLANNER_ENDPOINT'] : undefined;
  let database: TenantDatabase | undefined;
  let routing: ConsumerRouting | undefined;
  let localQueue: ReturnType<typeof createLocalQueue> | undefined;
  let temporal: Awaited<ReturnType<typeof openTemporalHandoff>> | undefined;
  let consumer: ReturnType<typeof createQueueOrchestrator> | undefined;
  let planner: ReturnType<typeof createPlannerQueueDispatch> | undefined;
  let closed = false;

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    localQueue?.close();
    const plannerStopped = await Promise.allSettled([planner?.close()]);
    const stopped = await Promise.allSettled([
      temporal?.close(),
      routing?.close(),
      database?.close(),
    ]);
    if ([...plannerStopped, ...stopped].some((result) => result.status === 'rejected'))
      throw new Error('Local reference cleanup unavailable');
  }

  try {
    if (signal?.aborted) throw new Error();
    database = ports.openDatabase({
      connectionString: config.tenantDatabaseUrl,
      schema: config.schema,
      transactionTimeoutMs: 30_000,
    });
    routing = ports.openRouting({
      connectionString: config.metadataDatabaseUrl,
      schema: config.schema,
    });
    const store = openWorkflowHandoffStore(database, routing, {
      tenantId: config.tenantId,
      deferPendingPlanner: plannerEndpoint !== undefined,
      readReviewReadiness: ports.readReviewReadiness,
    });
    const admission = ports.createAdmission(
      {
        tenantId: config.tenantId,
        connectionString: config.tenantDatabaseUrl,
        schema: config.schema,
      },
      database,
      config.developerMock,
    );
    if (operation === 'consume') {
      localQueue = ports.createQueue({
        queueUrl: config.queueUrl,
        endpoint: config.sqsEndpoint,
        region: config.region,
        timeoutMs: 10_000,
        maxAttempts: 1,
      });
      temporal = await ports.openTemporal(
        {
          address: config.temporalAddress,
          namespace: config.namespace,
          rpcTimeoutMs: 10_000,
        },
        signal,
      );
      if (signal?.aborted) throw new Error();
      if (plannerEndpoint !== undefined) {
        planner = createPlannerQueueDispatch({
          tenantId: config.tenantId,
          database,
          routing,
          endpoint: plannerEndpoint,
        });
      }
      consumer = createQueueOrchestrator({
        tenantId: config.tenantId,
        topology: {
          namespace: config.namespace,
          orchestratorQueue: config.orchestratorQueue,
          agentQueue: config.agentQueue,
        },
        queue: localQueue.queue,
        store,
        admission,
        temporal,
        ...(planner ? { planner } : {}),
      });
    }
    return Object.freeze({
      async pollOnce(requestSignal?: AbortSignal) {
        if (!consumer) throw new Error('Local reference consumer unavailable');
        return consumer.pollOnce(requestSignal);
      },
      async cancelBeforeStart(referenceId: string, requestSignal?: AbortSignal) {
        const handoff = await store.findForCancellation(referenceId, requestSignal);
        if (!handoff) throw new Error('Reference cancellation unavailable');
        const cancelled = await store.cancelBeforeStart(handoff, requestSignal);
        return {
          kind: 'cancelled_before_start' as const,
          runId: cancelled.runId,
          workflowId: cancelled.workflowId,
        };
      },
      close,
    });
  } catch {
    await close();
    throw new Error('Local reference startup unavailable');
  }
}

/** Actual local-profile composition. No migration URL, queue claim or Cloud fallback. */
export async function openReferenceQueueRuntime(
  environment: NodeJS.ProcessEnv,
  signal?: AbortSignal,
  operation: 'consume' | 'cancel' = 'consume',
) {
  return openReferenceQueueRuntimeInternal(environment, signal, operation, {
    openDatabase: openTenantDatabase,
    openRouting: openWorkflowConsumerRouting,
    readReviewReadiness,
    createAdmission: createSnapshotAdmissionService,
    createQueue: createLocalQueue,
    openTemporal: openTemporalHandoff,
  });
}
