import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { openTenantDatabase, openReviewTransportStore, type TenantDatabase } from '@ctr/db';
import { readMockWorkerConfiguration } from './mock-execution.js';
import { createReferenceActivities } from './reference-activities.js';
import { readReferenceWorkerConfiguration } from './reference-configuration.js';
import { openTemporalHandoff } from './temporal-handoff.js';
import { reconcileReviewTransports } from './review-transport-reconciler.js';
import { resolveWorkerDatabaseReferences } from './database-references.js';

/** Actual fixed-profile launcher with separate orchestration and activity queues. */
export async function runReferenceWorker(
  args: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<void> {
  if (args.length === 1 && args[0] === '--help') {
    console.info('Usage: worker:reference');
    console.info(
      'Runs local-synthetic orchestration and configured mock activities on separate queues.',
    );
    return;
  }
  if (args.length) throw new Error('Invalid local reference worker command');
  const resolved = await resolveWorkerDatabaseReferences(environment, [
    'CTR_MOCK_TENANT_DATABASE_URL',
  ]);
  const configuration = readReferenceWorkerConfiguration(resolved);
  const mock = readMockWorkerConfiguration(resolved);
  if (
    !mock ||
    mock.tenantId !== configuration.tenantId ||
    mock.connectionString !== configuration.tenantDatabaseUrl ||
    mock.schema !== configuration.schema
  )
    throw new Error('Configured reference execution is required');

  let connection: NativeConnection | undefined;
  let database: TenantDatabase | undefined;
  const workers: Worker[] = [];
  const runs: Promise<void>[] = [];
  let stopping = false;
  let reconciliation: Promise<void> | undefined;
  let temporal: Awaited<ReturnType<typeof openTemporalHandoff>> | undefined;
  const reconciliationStop = new AbortController();
  const shutdown = () => {
    stopping = true;
    reconciliationStop.abort();
    for (const worker of workers) {
      if (worker.getState() === 'RUNNING') worker.shutdown();
    }
  };
  const check = () => {
    if (stopping || signal?.aborted) throw new Error('Reference worker stopped');
  };
  signal?.addEventListener('abort', shutdown, { once: true });
  try {
    check();
    // The real client checks connection reachability with a bounded timeout
    // before constructing native workers. Namespace retention is checked by the
    // handoff adapter before any fresh start. This never selects a Cloud fallback.
    temporal = await openTemporalHandoff(
      {
        address: configuration.temporalAddress,
        namespace: configuration.namespace,
        rpcTimeoutMs: 10_000,
      },
      signal,
    );
    check();
    database = openTenantDatabase({
      connectionString: configuration.tenantDatabaseUrl,
      schema: configuration.schema,
      transactionTimeoutMs: 30_000,
    });
    reconciliation = reconcileReviewTransports(
      openReviewTransportStore(database, configuration.tenantId, configuration),
      temporal,
      reconciliationStop.signal,
    );
    connection = await NativeConnection.connect({ address: configuration.temporalAddress });
    check();
    const orchestration = await Worker.create({
      connection,
      namespace: configuration.namespace,
      taskQueue: configuration.orchestratorQueue,
      workflowsPath: fileURLToPath(
        new URL(
          import.meta.url.endsWith('.ts') ? './reference-workflows.ts' : './reference-workflows.js',
          import.meta.url,
        ),
      ),
      maxConcurrentWorkflowTaskExecutions: 2,
      // Temporal Core requires >= 2 workflow task pollers when sticky caching (maxCachedWorkflows > 0) is enabled.
      maxConcurrentWorkflowTaskPolls: 2,
      maxCachedWorkflows: 8,
      workflowThreadPoolSize: 1,
      shutdownGraceTime: '10 seconds',
      shutdownForceTime: '20 seconds',
    });
    workers.push(orchestration);
    const orchestrationRun = orchestration.run();
    // Immediately observe rejection while the second worker initializes.
    void orchestrationRun.catch(() => shutdown());
    runs.push(orchestrationRun);
    check();
    const agents = await Worker.create({
      connection,
      namespace: configuration.namespace,
      taskQueue: configuration.agentQueue,
      activities: createReferenceActivities(mock, database, configuration),
      maxConcurrentActivityTaskExecutions: 1,
      maxConcurrentActivityTaskPolls: 1,
      shutdownGraceTime: '10 seconds',
      shutdownForceTime: '20 seconds',
    });
    workers.push(agents);
    const agentRun = agents.run();
    void agentRun.catch(() => shutdown());
    runs.push(agentRun);
    check();
    console.info(JSON.stringify({ kind: 'reference_workers_running' }));
    await Promise.all(runs);
    if (!stopping) throw new Error('Reference worker stopped unexpectedly');
  } catch {
    throw new Error('Local reference worker unavailable');
  } finally {
    signal?.removeEventListener('abort', shutdown);
    shutdown();
    await Promise.allSettled(runs);
    try {
      await reconciliation;
    } finally {
      try {
        await temporal?.close();
      } finally {
        try {
          await connection?.close();
        } finally {
          await database?.close();
        }
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const stop = new AbortController();
  let exitCode = 1;
  const interrupt = () => {
    exitCode = 130;
    stop.abort();
  };
  const terminate = () => {
    exitCode = 143;
    stop.abort();
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    await runReferenceWorker(process.argv.slice(2), process.env, stop.signal);
    if (stop.signal.aborted) process.exitCode = exitCode;
  } catch {
    console.error('Local reference worker unavailable');
    process.exitCode = exitCode;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', terminate);
  }
}
