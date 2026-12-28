import { addAbortListener } from 'node:events';
import { deserialize, serialize } from 'node:v8';
import type { WorkflowNodeHandlers } from './workflow-node-dispatch.js';

type Dependencies = Readonly<Record<string, unknown>>;
type Work = {
  head: string;
  timeoutMs: number;
  maxCostMicrousd: number;
  dependencies: Dependencies;
  signal: AbortSignal;
};
export interface ScannerSpecialistOptions {
  /** Trusted run-bound inputs, supplied by admission. */
  head: string;
  inventory: {
    scanners: readonly { key: string }[];
    agents: readonly { key: string; manifestVersion: string }[];
  };
  scan: (input: Work & { scanner: string }) => unknown | Promise<unknown>;
  review: (input: Work & { agent: string; manifestVersion: string }) => unknown | Promise<unknown>;
  signal?: AbortSignal;
}

async function bounded(
  timeoutMs: number,
  parent: AbortSignal | undefined,
  identity: Record<string, string>,
  run: (signal: AbortSignal) => unknown,
): Promise<unknown> {
  if (parent?.aborted) throw new Error('Cancelled');
  const controller = new AbortController();
  let rejectStopped: (reason: Error) => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => {
    rejectStopped = reject;
  });
  const stop = () => {
    controller.abort();
    rejectStopped(new Error('Stopped'));
  };
  const subscription = parent ? addAbortListener(parent, stop) : undefined;
  const deadline = performance.now() + timeoutMs;
  const timer = setTimeout(stop, timeoutMs);
  const ensureActive = () => {
    if (controller.signal.aborted || performance.now() >= deadline) throw new Error('Stopped');
  };
  try {
    // Register cancellation before invoking the operation, including synchronous throws.
    const result = await Promise.race([
      Promise.resolve().then(() => {
        ensureActive();
        return run(controller.signal);
      }),
      stopped,
    ]).then((output) => {
      ensureActive();
      return snapshotResult(output, identity);
    });
    // Validation can consume the remaining time or trigger cancellation.
    ensureActive();
    return result;
  } finally {
    if (performance.now() >= deadline) controller.abort();
    clearTimeout(timer);
    subscription?.[Symbol.dispose]();
  }
}

function checkIdentity(result: object, identity: Record<string, string>): void {
  for (const [key, expected] of Object.entries(identity)) {
    const descriptor = Object.getOwnPropertyDescriptor(result, key);
    if (
      !descriptor?.enumerable ||
      !Object.hasOwn(descriptor, 'value') ||
      descriptor.value !== expected
    )
      throw new Error('Result identity mismatch');
  }
}

function snapshotResult(result: unknown, identity: Record<string, string>): object {
  if (typeof result !== 'object' || result === null) throw new Error('Invalid result');
  checkIdentity(result, identity);

  // V8 serialization copies buffer views and rejects shared buffers instead of sharing bytes.
  const snapshot: unknown = deserialize(serialize(result));
  if (
    typeof snapshot !== 'object' ||
    snapshot === null ||
    Object.getPrototypeOf(snapshot) !== Object.prototype
  )
    throw new Error('Invalid result snapshot');
  // Copying other properties can run getters that change the identity.
  checkIdentity(snapshot, identity);
  return snapshot;
}

/** Construct handlers for one admitted run. The caller must authenticate all supplied inputs. */
export function createScannerSpecialistHandlers(
  options: ScannerSpecialistOptions,
): Pick<WorkflowNodeHandlers, 'shared_scanner' | 'specialist_agent'> {
  const { head, scan, review, signal } = options;
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) throw new Error('Invalid pinned head');
  const scanners = options.inventory.scanners.map(({ key }) => key);
  const agents = options.inventory.agents.map(({ key, manifestVersion }) => ({
    key,
    manifestVersion,
  }));
  return {
    shared_scanner: ({ node, dependencies }) => {
      const { scanner, timeoutMs, maxCostMicrousd } = node.config;
      if (scanners.filter((key) => key === scanner).length !== 1)
        return Promise.reject(new Error('Scanner unavailable'));
      return bounded(timeoutMs, signal, { scanner, head }, (workSignal) =>
        scan({ scanner, head, timeoutMs, maxCostMicrousd, dependencies, signal: workSignal }),
      );
    },
    specialist_agent: ({ node, dependencies }) => {
      const { agent, manifestVersion, timeoutMs, maxCostMicrousd } = node.config;
      if (
        agents.filter((item) => item.key === agent && item.manifestVersion === manifestVersion)
          .length !== 1
      )
        return Promise.reject(new Error('Agent unavailable'));
      return bounded(timeoutMs, signal, { agent, manifestVersion, head }, (workSignal) =>
        review({
          agent,
          manifestVersion,
          head,
          timeoutMs,
          maxCostMicrousd,
          dependencies,
          signal: workSignal,
        }),
      );
    },
  };
}
