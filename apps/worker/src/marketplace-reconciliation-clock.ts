import {
  marketplaceDriftReport,
  type DriftReport,
  type Reader,
} from './marketplace-drift-report.js';

export interface MarketplaceReconciliationClockOptions {
  /** Explicit opt-in cadence, in milliseconds. */
  readonly intervalMs: number;
  readonly now: () => number;
  readonly setInterval: (callback: () => void, intervalMs: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
  readonly marketplace: Reader;
  readonly local: Reader;
  readonly sink: (report: Extract<DriftReport, { kind: 'complete' }>) => Promise<void>;
}

export interface MarketplaceReconciliationClock {
  /** Stops future ticks and resolves after an active report and sink have drained. */
  stop(): Promise<void>;
}

/** Starts opt-in scheduled, read-only Marketplace reconciliation with injected time and timer. */
export function startMarketplaceReconciliationClock(
  options: MarketplaceReconciliationClockOptions,
): MarketplaceReconciliationClock {
  if (!Number.isSafeInteger(options.intervalMs) || options.intervalMs <= 0)
    throw new Error('Invalid reconciliation interval');
  if (!Number.isSafeInteger(options.now())) throw new Error('Invalid reconciliation clock');

  let stopped = false;
  let runNumber = 0;
  let active: Promise<void> | undefined;
  let stopPromise: Promise<void> | undefined;
  const handle = options.setInterval(() => {
    if (stopped || active) return;
    const runId = `marketplace-reconciliation-${options.now()}-${++runNumber}`;
    active = (async () => {
      const report = await marketplaceDriftReport({
        runId,
        marketplace: options.marketplace,
        local: options.local,
      });
      if (report.kind === 'complete') await options.sink(report);
    })()
      .catch(() => undefined)
      .finally(() => {
        active = undefined;
      });
  }, options.intervalMs);

  return {
    stop() {
      if (stopPromise) return stopPromise;
      stopped = true;
      options.clearInterval(handle);
      stopPromise = active?.then(() => undefined) ?? Promise.resolve();
      return stopPromise;
    },
  };
}
