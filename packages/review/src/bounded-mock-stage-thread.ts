import { parentPort, workerData } from 'node:worker_threads';
import {
  composeConsolidatedReview,
  runMockReview,
  runObservedMockReview,
  type ReviewInput,
} from '@ctr/review';

// This worker has no provider credentials, tenant database connection or arbitrary command port.
if (workerData?.mode === 'observed-mock-v1') {
  const { result, observations } = await runObservedMockReview(workerData.input as ReviewInput, {
    now: () => new Date(),
  });
  const publication = composeConsolidatedReview(result);
  parentPort?.postMessage({ result, publication, observations });
} else {
  const result = await runMockReview(workerData as ReviewInput);
  const publication = composeConsolidatedReview(result);
  parentPort?.postMessage({ result, publication });
}
