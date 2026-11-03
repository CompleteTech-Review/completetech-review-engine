import { fileURLToPath } from 'node:url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { loadEnvFile, parseConfig } from '@ctr/config';
import * as activities from './activities.js';

loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));

const TASK_QUEUE = 'completetech-review';

const config = parseConfig();
if (config.TEMPORAL_ADDRESS === undefined) {
  console.error('TEMPORAL_ADDRESS is required to start the worker');
  process.exit(1);
}

const connection = await NativeConnection.connect({ address: config.TEMPORAL_ADDRESS });
const worker = await Worker.create({
  connection,
  namespace: 'default',
  taskQueue: TASK_QUEUE,
  workflowsPath: fileURLToPath(new URL('./workflows.js', import.meta.url)),
  activities,
});

const shutdown = (signal: string): void => {
  console.info({ signal }, 'shutting down worker');
  worker.shutdown();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

console.info(`worker listening on task queue ${TASK_QUEUE}`);
try {
  await worker.run();
} finally {
  await connection.close();
}
