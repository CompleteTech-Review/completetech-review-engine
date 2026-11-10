/** A response read in full: the status and the complete body text. */
export interface ServingPage {
  readonly status: number;
  readonly body: string;
}

/**
 * Requests `url` and reads the whole body, retrying until `deadlineAt`.
 *
 * Each attempt has its own `attemptMs` timer. The timer covers the headers and the body, because the
 * body is read inside the attempt. A body that stalls past the timer is therefore a failed attempt
 * and is retried like any other, instead of escaping the retry loop after it has returned. The last
 * error is thrown once the deadline has passed, so a real failure still surfaces.
 */
export async function readServingPage(
  url: string,
  options: {
    readonly deadlineAt: number;
    readonly attemptMs?: number;
    /** Runs before each attempt. It may throw to stop waiting, for example when the process has exited. */
    readonly beforeAttempt?: () => void;
  },
): Promise<ServingPage> {
  const attemptMs = options.attemptMs ?? 2_000;
  for (;;) {
    options.beforeAttempt?.();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(attemptMs) });
      const body = await response.text();
      return { status: response.status, body };
    } catch (error) {
      if (Date.now() > options.deadlineAt) {
        throw error;
      }
      await sleep(250);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
