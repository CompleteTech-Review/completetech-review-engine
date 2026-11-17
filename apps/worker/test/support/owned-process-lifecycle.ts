import type { ChildProcess } from 'node:child_process';

/** Fixed lifecycle evidence for this fixture's exact child, never arbitrary PIDs. */
export interface OwnedProcessExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly unexpected: boolean;
  readonly forced: boolean;
  readonly launchFailed: boolean;
}

export function watchOwnedProcess(
  child: ChildProcess,
  onUnexpected: () => void,
  shutdownMs = 15_000,
) {
  let shutdownExpected = false;
  let unexpected = false;
  let forced = false;
  let launchFailed = false;
  let result: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  let shutdown: Promise<OwnedProcessExit> | undefined;
  const closed = new Promise<void>((resolve) => {
    child.once('error', () => {
      launchFailed = true;
      unexpected = true;
      onUnexpected();
    });
    child.once('close', (code, signal) => {
      result = { code, signal };
      if (!shutdownExpected) {
        unexpected = true;
        onUnexpected();
      }
      resolve();
    });
  });
  return Object.freeze({
    close(): Promise<OwnedProcessExit> {
      shutdown ??= (async () => {
        // An exit can precede its close callback. Starting teardown in that gap
        // must not turn an already abnormal lifecycle into an expected one.
        if (child.exitCode !== null || child.signalCode !== null) unexpected = true;
        shutdownExpected = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          if (!result) {
            child.kill('SIGTERM');
            timer = setTimeout(() => {
              forced = true;
              child.kill('SIGKILL');
            }, shutdownMs);
          }
          await closed;
          return Object.freeze({ ...result!, unexpected, forced, launchFailed });
        } finally {
          clearTimeout(timer);
        }
      })();
      return shutdown;
    },
  });
}

export function cleanOwnedProcessExit(result: OwnedProcessExit): boolean {
  return (
    result.code === 0 &&
    result.signal === null &&
    !result.unexpected &&
    !result.forced &&
    !result.launchFailed
  );
}
