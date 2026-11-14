import { fileURLToPath } from 'node:url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { loadEnvFile, parseConfig } from '@ctr/config';
import * as activities from './activities.js';
import { createMockCompletionActivity } from './mock-activity.js';
import { openTenantDatabase } from '@ctr/db';
import { createMockReviewExecutor, readMockWorkerConfiguration } from './mock-execution.js';
import { reviewWorkerTaskQueue } from './task-routing.js';

loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));

const config = parseConfig();
if (config.TEMPORAL_ADDRESS === undefined) {
  console.error('TEMPORAL_ADDRESS is required to start the worker');
  process.exit(1);
}

const mockConfiguration = readMockWorkerConfiguration(process.env);
const taskQueue = reviewWorkerTaskQueue(mockConfiguration, process.env['CTR_MOCK_TASK_QUEUE_KEY']);
const tenantDatabase = mockConfiguration
  ? openTenantDatabase({
      connectionString: mockConfiguration.connectionString,
      schema: mockConfiguration.schema,
      transactionTimeoutMs: 30000,
    })
  : undefined;
const mockExecutor =
  mockConfiguration && tenantDatabase
    ? createMockReviewExecutor(mockConfiguration, tenantDatabase)
    : undefined;

let connection: NativeConnection | undefined;
let worker: Worker | undefined;
const interrupt = (): void => worker?.shutdown();
try {
  connection = await NativeConnection.connect({ address: config.TEMPORAL_ADDRESS });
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
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  console.info(`worker listening on task queue ${taskQueue}`);
  await worker.run();
} finally {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  try {
    await connection?.close();
  } finally {
    await tenantDatabase?.close();
  }
}
