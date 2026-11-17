import {
  memoizeShutdown,
  observeWithin,
  SHUTDOWN_BUDGETS,
  WATCHDOG_SHUTDOWN_MS,
} from './fixture-shutdown-protocol.mjs';

/** A timeout bounds the report, never the underlying ordered cleanup. */
export function createSupervisorLifecycle({ phase, failure, endPool, stopWatchdog, disconnect }) {
  let stopping = false;
  let finish;
  const initialization = new Promise((resolve) => {
    finish = resolve;
  });
  const failures = [];
  let reportedFailure = false;
  const fail = () => {
    if (!reportedFailure) {
      reportedFailure = true;
      failure();
    }
  };
  const run = memoizeShutdown(
    () =>
      new Promise((resolve) => {
        let reported = false;
        const report = (complete) => {
          if (!complete) fail();
          if (!reported) {
            reported = true;
            resolve({ complete });
          }
        };
        const stage = async (work, budget) => {
          const actual = Promise.resolve().then(work);
          const observation = await observeWithin(actual, budget, failures);
          if (observation.status !== 'fulfilled') report(false);
          // Even after a timeout, observe the actual outcome before the next stage.
          try {
            await actual;
          } catch {
            fail();
          }
        };
        const cleanup = async () => {
          await stage(() => initialization, SHUTDOWN_BUDGETS.initializationMs);
          phase('pool-start');
          await stage(endPool, SHUTDOWN_BUDGETS.setupPoolMs);
          phase('pool-end');
          await stage(stopWatchdog, WATCHDOG_SHUTDOWN_MS);
          phase('shutdown-end');
          disconnect();
          report(failures.length === 0 && !reportedFailure);
        };
        cleanup().catch(() => report(false));
      }),
  );
  return {
    get stopping() {
      return stopping;
    },
    stop() {
      stopping = true;
      return run();
    },
    finishInitialization() {
      finish();
    },
  };
}
