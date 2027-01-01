import type { RecoveryRuntimeMeasurements } from './measurements.js';
import type { RecoverySweepSummary } from './recovery-sweeps.js';

/** Structurally compatible with the worker's SweepResult. */
export interface SweepReport {
  readonly admitted: number;
  readonly reused: number;
  readonly failed: number;
}

/** One instance per ordered, non-overlapping sweep stream. State is process-local. */
export function createSweepReporter(
  measurements: Pick<RecoveryRuntimeMeasurements, 'recordRecoverySweep'>,
  alert: (event: { readonly missedPullRequests: number }) => void | Promise<void>,
): (result: SweepReport) => Promise<void> {
  let previousMissedPullRequests: number | null = null;
  return (result) => {
    let admitted: number;
    let reused: number;
    let failed: number;
    try {
      if (!result) throw new TypeError('Invalid sweep result');
      admitted = result.admitted;
      reused = result.reused;
      failed = result.failed;
      if (![admitted, reused, failed].every((value) => Number.isSafeInteger(value) && value >= 0)) {
        throw new TypeError('Invalid sweep result');
      }
    } catch (error) {
      previousMissedPullRequests = null;
      throw error;
    }
    const missedPullRequests = admitted;
    const complete = failed === 0;
    const twoPositiveEligible =
      complete &&
      previousMissedPullRequests !== null &&
      previousMissedPullRequests > 0 &&
      missedPullRequests > 0;
    const summary: RecoverySweepSummary = complete
      ? { evidence: 'complete', missedPullRequests, twoPositiveEligible }
      : { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null };

    // Keep stream state independent from the summary object exposed to instrumentation.
    previousMissedPullRequests = complete ? missedPullRequests : null;

    let measurementFailed = false;
    let measurementError: unknown;
    try {
      measurements.recordRecoverySweep(summary);
    } catch (error) {
      measurementFailed = true;
      measurementError = error;
    }

    const alertResult = twoPositiveEligible
      ? Promise.resolve().then(() => alert({ missedPullRequests }))
      : Promise.resolve();
    if (!measurementFailed) return alertResult;
    return alertResult.then(
      () => Promise.reject(measurementError),
      (alertError: unknown) =>
        Promise.reject(
          new AggregateError(
            [measurementError, alertError],
            'Sweep measurement and alert both failed',
          ),
        ),
    );
  };
}
