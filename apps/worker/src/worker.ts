import { fileURLToPath } from 'node:url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { loadEnvFile, parseConfig } from '@ctr/config';
import * as activities from './activities.js';
import { createMockCompletionActivity } from './mock-activity.js';
import { openTenantDatabase } from '@ctr/db';
import { createMockReviewExecutor, readMockWorkerConfiguration } from './mock-execution.js';
import {
  createWorkerShutdownHandler,
  runWorkerUnlessShutdownRequested,
  runWithWorkerRuntimeTelemetry,
} from './runtime-telemetry.js';
import { reviewWorkerTaskQueue } from './task-routing.js';
import { resolveWorkerDatabaseReferences } from './database-references.js';

loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));

const mockConfigured =
  process.env['CTR_REVIEW_EXECUTION_MODE'] !== undefined ||
  process.env['CTR_MOCK_TENANT_ID'] !== undefined ||
  process.env['CTR_MOCK_TENANT_DATABASE_URL'] !== undefined ||
  process.env['CTR_MOCK_TENANT_DATABASE_URL_FILE'] !== undefined ||
  process.env['CTR_MOCK_DATABASE_SCHEMA'] !== undefined ||
  process.env['CTR_MOCK_TIMEOUT_MS'] !== undefined;
const environment = await resolveWorkerDatabaseReferences(
  process.env,
  mockConfigured ? ['CTR_MOCK_TENANT_DATABASE_URL'] : [],
);
const config = parseConfig(environment);
const temporalAddress = config.TEMPORAL_ADDRESS;
if (temporalAddress === undefined) {
  console.error('TEMPORAL_ADDRESS is required to start the worker');
  process.exit(1);
}

try {
  await runWithWorkerRuntimeTelemetry({
    env: environment,
    warn: (message) => console.warn(message),
    run: async ({ telemetry, onShutdown }) => {
      const mockConfiguration = readMockWorkerConfiguration(environment);
      const taskQueue = reviewWorkerTaskQueue(
        mockConfiguration,
        environment['CTR_MOCK_TASK_QUEUE_KEY'],
      );
      const tenantDatabase = mockConfiguration
        ? openTenantDatabase({
            connectionString: mockConfiguration.connectionString,
            schema: mockConfiguration.schema,
            transactionTimeoutMs: 30000,
          })
        : undefined;
      let connection: NativeConnection | undefined;
      let worker: Worker | undefined;
      try {
        const mockExecutor =
          mockConfiguration && tenantDatabase
            ? createMockReviewExecutor(
                mockConfiguration,
                tenantDatabase,
                undefined,
                undefined,
                undefined,
                telemetry.enabled ? telemetry.measurements : undefined,
              )
            : undefined;
        connection = await NativeConnection.connect({ address: temporalAddress });
        worker = await Worker.create({
          connection,
          namespace: 'default',
          taskQueue,
          workflowsPath: fileURLToPath(new URL('./workflows.js', import.meta.url)),
          activities: mockExecutor
            ? {
                ...activities,
                completeReview: createMockCompletionActivity(mockExecutor),
              }
            : activities,
        });
        const shutdown = createWorkerShutdownHandler(worker);
        onShutdown(shutdown.handler);
        console.info(`worker listening on task queue ${taskQueue}`);
        await runWorkerUnlessShutdownRequested(worker, shutdown.wasRequested);
      } finally {
        try {
          await connection?.close();
        } finally {
          await tenantDatabase?.close();
        }
      }
    },
  });
} catch {
  // Startup failures may carry endpoints, credentials or environment values.
  console.error('Worker startup failed');
  process.exitCode = 1;
}
