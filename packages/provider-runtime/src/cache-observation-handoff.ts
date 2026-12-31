import type { WireResult } from './protocol.js';
import type { RunCacheObservation } from './run-cache-observations.js';

export type CacheObservationCapture = (result: Pick<WireResult, 'usage' | 'cacheUsage'>) => void;

/** Per-call offline sink. Its identities must come from the trusted run caller. */
export interface RunCacheObservationHandoff {
  readonly capture: CacheObservationCapture;
  readonly observations: readonly RunCacheObservation[];
}

export function createRunCacheObservationHandoff(
  runId: string,
  invocationId: string,
): RunCacheObservationHandoff {
  const observations: RunCacheObservation[] = [];
  return Object.freeze({
    capture(result: Pick<WireResult, 'usage' | 'cacheUsage'>) {
      observations.push(
        Object.freeze({
          runId,
          invocationId,
          usage: Object.freeze({ ...result.usage }),
          ...(result.cacheUsage === undefined
            ? {}
            : { cacheUsage: Object.freeze({ ...result.cacheUsage }) }),
        }),
      );
    },
    get observations() {
      return Object.freeze([...observations]);
    },
  });
}
