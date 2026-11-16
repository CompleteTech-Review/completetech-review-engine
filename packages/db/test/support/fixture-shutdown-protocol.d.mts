/** Time limits bound observation, not proof that cleanup completed. */
export const SHUTDOWN_BUDGETS: Readonly<{
  initializationMs: 10000;
  setupPoolMs: 1000;
  serverGraceMs: 10000;
  serverExitMs: 1000;
  rootRemovalMs: 1000;
  watchdogExitMs: 1000;
  supervisorExitMs: 1000;
  stdioMs: 1000;
}>;
export const WATCHDOG_SHUTDOWN_MS: number;
export const SUPERVISOR_SHUTDOWN_MS: number;
export const CONTROLLER_SHUTDOWN_MS: number;

export type ShutdownObservation<T> =
  | { status: 'fulfilled'; value: T }
  | { status: 'rejected'; reason: unknown }
  | { status: 'timeout' };

/** Rejections, including late ones, are appended to failuresArray once per observation. */
export function observeWithin<T>(
  workPromise: PromiseLike<T>,
  ms: number,
  failuresArray: unknown[],
): Promise<ShutdownObservation<Awaited<T>>>;

/** The caller must observe the returned promise, including its rejection. */
export function memoizeShutdown<T>(action: () => T): () => Promise<Awaited<T>>;
