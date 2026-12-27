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

async function bounded<T>(
  timeoutMs: number,
  parent: AbortSignal | undefined,
  run: (signal: AbortSignal) => T | Promise<T>,
): Promise<T> {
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
  parent?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, timeoutMs);
  try {
    // Register cancellation before invoking the operation, including synchronous throws.
    return await Promise.race([
      Promise.resolve().then(() => {
        if (controller.signal.aborted) throw new Error('Cancelled');
        return run(controller.signal);
      }),
      stopped,
    ]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', stop);
  }
}

function resultMatches(result: unknown, identity: Record<string, string>): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    Object.entries(identity).every(
      ([key, value]) =>
        Object.hasOwn(result, key) && (result as Record<string, unknown>)[key] === value,
    )
  );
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
    shared_scanner: async ({ node, dependencies }) => {
      const { scanner, timeoutMs, maxCostMicrousd } = node.config;
      if (scanners.filter((key) => key === scanner).length !== 1)
        throw new Error('Scanner unavailable');
      const result = await bounded(timeoutMs, signal, (workSignal) =>
        scan({ scanner, head, timeoutMs, maxCostMicrousd, dependencies, signal: workSignal }),
      );
      if (!resultMatches(result, { scanner, head }))
        throw new Error('Scanner result identity mismatch');
      return result;
    },
    specialist_agent: async ({ node, dependencies }) => {
      const { agent, manifestVersion, timeoutMs, maxCostMicrousd } = node.config;
      if (
        agents.filter((item) => item.key === agent && item.manifestVersion === manifestVersion)
          .length !== 1
      )
        throw new Error('Agent unavailable');
      const result = await bounded(timeoutMs, signal, (workSignal) =>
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
      if (!resultMatches(result, { agent, manifestVersion, head }))
        throw new Error('Agent result identity mismatch');
      return result;
    },
  };
}
