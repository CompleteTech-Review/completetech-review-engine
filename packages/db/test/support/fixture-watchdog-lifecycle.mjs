import { memoizeShutdown, observeWithin, SHUTDOWN_BUDGETS } from './fixture-shutdown-protocol.mjs';

// Observations are bounded; actual work remains owned until it settles.
export function createWatchdogLifecycle({ phase, failure, remove, disconnect }) {
  let stopping = false;
  let initializationDone;
  const initialization = new Promise((resolve) => {
    initializationDone = resolve;
  });
  let root;
  let server;
  let serverExit;
  let operation;
  const failures = [];
  const fail = () => {
    failure();
  };
  const attempt = memoizeShutdown(async () => {
    const actual = (async () => {
      await initialization;
      if (server) {
        if (server.exitCode === null && server.signalCode === null && server.pid) {
          phase('sigint');
          try {
            server.kill('SIGINT');
          } catch {
            fail();
          }
          const timer = globalThis.setTimeout(() => {
            if (server.exitCode === null && server.signalCode === null) {
              phase('sigkill');
              try {
                server.kill('SIGKILL');
              } catch {
                fail();
              }
            }
          }, SHUTDOWN_BUDGETS.serverGraceMs);
          const didExit = await serverExit;
          globalThis.clearTimeout(timer);
          if (didExit) phase('server-exit');
        } else {
          if (await serverExit) phase('server-exit');
        }
      }
      phase('remove-start');
      if (root) await remove(root);
      phase('remove-end');
      disconnect();
    })();
    // Observe eventual failure even if the bounded attempt has already returned.
    actual.catch(fail);
    const init = await observeWithin(initialization, SHUTDOWN_BUDGETS.initializationMs, failures);
    if (init.status !== 'fulfilled') return { initialization: init.status, complete: false };
    // The grace and exit budget include time spent waiting for the real exit.
    const exited = server
      ? await observeWithin(
          serverExit,
          SHUTDOWN_BUDGETS.serverGraceMs + SHUTDOWN_BUDGETS.serverExitMs,
          failures,
        )
      : { status: 'fulfilled' };
    if (exited.status !== 'fulfilled')
      return { initialization: init.status, serverExit: exited.status, complete: false };
    const removed = await observeWithin(actual, SHUTDOWN_BUDGETS.rootRemovalMs, failures);
    return {
      initialization: init.status,
      serverExit: exited.status,
      completion: removed.status,
      complete: removed.status === 'fulfilled',
    };
  });
  return {
    get stopping() {
      return stopping;
    },
    get failures() {
      return failures;
    },
    setRoot(value) {
      root = value;
    },
    setOperation(value) {
      operation = value;
      if (stopping && operation) {
        try {
          operation.kill('SIGTERM');
        } catch {
          fail();
        }
      }
    },
    setServer(value, exited) {
      server = value;
      serverExit = exited;
    },
    finishInitialization() {
      initializationDone();
    },
    stop() {
      if (!stopping) {
        stopping = true;
        phase('stop');
        if (operation) {
          try {
            operation.kill('SIGTERM');
          } catch {
            fail();
          }
        }
      }
      return attempt();
    },
  };
}
