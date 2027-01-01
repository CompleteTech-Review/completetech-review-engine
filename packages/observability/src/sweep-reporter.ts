import type { RecoveryRuntimeMeasurements } from './measurements.js';
import type { RecoverySweepSummary } from './recovery-sweeps.js';

/** Structurally compatible with the worker's SweepResult. */
export interface SweepReport {
  readonly admitted: number;
  readonly reused: number;
  readonly failed: number;
}

export interface SweepCheckpoint {
  readonly sequence: number;
  readonly complete: boolean;
  readonly missedPullRequests: number | null;
}

export interface SweepCheckpointStore {
  load(streamId: string): SweepCheckpoint | null | Promise<SweepCheckpoint | null>;
  save(streamId: string, checkpoint: SweepCheckpoint): void | Promise<void>;
}

export interface SweepReporterOptions {
  readonly checkpoint: {
    readonly streamId: string;
    readonly store: SweepCheckpointStore;
  };
}

export interface SweepSequence {
  readonly sequence: number;
}

/** One instance per ordered, non-overlapping sweep stream. State is process-local. */
export function createSweepReporter(
  measurements: Pick<RecoveryRuntimeMeasurements, 'recordRecoverySweep'>,
  alert: (event: { readonly missedPullRequests: number }) => void | Promise<void>,
  options?: SweepReporterOptions,
): (result: SweepReport, sequence?: SweepSequence) => Promise<void> {
  let previousMissedPullRequests: number | null = null;
  return (result, suppliedSequence) => {
    if (
      !result ||
      ![result.admitted, result.reused, result.failed].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      )
    ) {
      previousMissedPullRequests = null;
      throw new TypeError('Invalid sweep result');
    }
    if (
      options &&
      (!suppliedSequence ||
        !Number.isSafeInteger(suppliedSequence.sequence) ||
        suppliedSequence.sequence < 0)
    ) {
      previousMissedPullRequests = null;
      throw new TypeError('Invalid sweep sequence');
    }
    const missedPullRequests = result.admitted;
    const complete = result.failed === 0;
    const processLocalEligibility =
      complete &&
      previousMissedPullRequests !== null &&
      previousMissedPullRequests > 0 &&
      missedPullRequests > 0;
    const finish = (twoPositiveEligible: boolean) => {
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
    if (!options) return finish(processLocalEligibility);

    const { streamId, store } = options.checkpoint;
    const sequence = suppliedSequence!.sequence;
    return Promise.resolve()
      .then(() => store.load(streamId))
      .then(async (checkpoint) => {
        const validCheckpoint =
          checkpoint !== null &&
          Number.isSafeInteger(checkpoint.sequence) &&
          typeof checkpoint.complete === 'boolean' &&
          (checkpoint.complete
            ? Number.isSafeInteger(checkpoint.missedPullRequests) &&
              checkpoint.missedPullRequests! >= 0
            : checkpoint.missedPullRequests === null);
        const immediatelyPrevious =
          validCheckpoint && checkpoint.sequence === sequence - 1 && checkpoint.complete;
        const twoPositiveEligible =
          complete &&
          immediatelyPrevious &&
          checkpoint.missedPullRequests !== null &&
          checkpoint.missedPullRequests > 0 &&
          missedPullRequests > 0;
        const staleOrRepeated = validCheckpoint && sequence <= checkpoint.sequence;
        const nextCheckpoint: SweepCheckpoint = staleOrRepeated
          ? { sequence, complete: false, missedPullRequests: null }
          : complete
            ? { sequence, complete: true, missedPullRequests }
            : { sequence, complete: false, missedPullRequests: null };
        await store.save(streamId, nextCheckpoint);
        return finish(twoPositiveEligible);
      })
      .catch((error: unknown) => {
        previousMissedPullRequests = null;
        throw error;
      });
  };
}
