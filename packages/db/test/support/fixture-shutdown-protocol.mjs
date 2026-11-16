/** Time limits bound observation, not proof that cleanup completed. */
export const SHUTDOWN_BUDGETS = Object.freeze({
  initializationMs: 10_000,
  setupPoolMs: 1_000,
  serverGraceMs: 10_000,
  serverExitMs: 1_000,
  rootRemovalMs: 1_000,
  watchdogExitMs: 1_000,
  supervisorExitMs: 1_000,
  stdioMs: 1_000,
});

export const WATCHDOG_SHUTDOWN_MS =
  SHUTDOWN_BUDGETS.serverGraceMs +
  SHUTDOWN_BUDGETS.serverExitMs +
  SHUTDOWN_BUDGETS.rootRemovalMs +
  SHUTDOWN_BUDGETS.watchdogExitMs;
export const SUPERVISOR_SHUTDOWN_MS =
  SHUTDOWN_BUDGETS.initializationMs + SHUTDOWN_BUDGETS.setupPoolMs + WATCHDOG_SHUTDOWN_MS;
export const CONTROLLER_SHUTDOWN_MS = SUPERVISOR_SHUTDOWN_MS + SHUTDOWN_BUDGETS.supervisorExitMs;

// The largest portable setTimeout delay; the complete controller budget fits.
const MAX_STAGE_MS = 2_147_483_647;

/** Observe work for at most ms; retain even rejections arriving after timeout. */
export function observeWithin(workPromise, ms, failuresArray) {
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > MAX_STAGE_MS) {
    throw new RangeError(
      'shutdown observation budget must be a positive finite safe integer within the timer limit',
    );
  }

  return new Promise((resolve) => {
    const timer = globalThis.setTimeout(() => resolve({ status: 'timeout' }), ms);
    Promise.resolve(workPromise).then(
      (value) => {
        globalThis.clearTimeout(timer);
        resolve({ status: 'fulfilled', value });
      },
      (reason) => {
        failuresArray.push(reason);
        globalThis.clearTimeout(timer);
        resolve({ status: 'rejected', reason });
      },
    );
  });
}

/** The caller must observe the returned promise, including its rejection. */
export function memoizeShutdown(action) {
  let shared;
  return () => {
    if (shared === undefined) {
      shared = Promise.resolve().then(action);
    }
    return shared;
  };
}
