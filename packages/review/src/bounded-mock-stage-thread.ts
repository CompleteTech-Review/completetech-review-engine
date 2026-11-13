import { parentPort, workerData } from 'node:worker_threads';
import { composeConsolidatedReview, runMockReview, type ReviewInput } from '@ctr/review';

// This worker has no provider credentials, tenant database connection or arbitrary command port.
const result = await runMockReview(workerData as ReviewInput);
const publication = composeConsolidatedReview(result);
parentPort?.postMessage({ result, publication });
