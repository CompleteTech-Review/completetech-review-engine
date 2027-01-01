import type { ReviewExecutionReceipt } from '@ctr/db';
import {
  DISABLED_MEASUREMENTS,
  parseObservabilityConfiguration,
  startRuntimeTelemetry,
  type ExecutionOutcome,
  type RuntimeMeasurements,
  type RuntimeTelemetry,
} from '@ctr/observability';

/**
 * Map a persisted execution receipt onto the existing fixed-cardinality runtime
 * execution outcomes. Replayed receipts always record as `replayed`; `timed_out`
 * collapses into `incomplete` to avoid adding a new metric label.
 */
export function classifyExecutionReceipt(receipt: ReviewExecutionReceipt): ExecutionOutcome {
  if (receipt.replayed) return 'replayed';
  switch (receipt.outcome.status) {
    case 'completed':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    case 'incomplete':
    case 'timed_out':
      return 'incomplete';
    case 'failed':
    default:
      return 'failed';
  }
}

/**
 * Map a thrown execution error onto the existing fixed-cardinality outcomes.
 * Caller cancellation (aborted signal or abort/cancel error name) records as `cancelled`.
 */
export function classifyExecutionError(error: unknown, signal?: AbortSignal): ExecutionOutcome {
  if (signal?.aborted) return 'cancelled';
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'CancelledError')) {
    return 'cancelled';
  }
  return 'failed';
}

/**
 * Safely begin one execution measurement. Exporter or SDK errors are isolated so
 * telemetry never blocks or rewrites a confirmed review execution.
 */
export function beginSafeExecution(measurements: RuntimeMeasurements | undefined): {
  finish(outcome: ExecutionOutcome): void;
} {
  let finished = false;
  let handle: ReturnType<RuntimeMeasurements['beginExecution']> | undefined;
  try {
    handle = (measurements ?? DISABLED_MEASUREMENTS).beginExecution();
  } catch {
    handle = undefined;
  }
  return {
    finish(outcome) {
      if (finished) return;
      finished = true;
      try {
        handle?.finish(outcome);
      } catch {
        /* Telemetry failure cannot change business results. */
      }
    },
  };
}

/** Start opt-in runtime telemetry for the worker process using explicit operator config. */
export async function startWorkerRuntimeTelemetry(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<RuntimeTelemetry> {
  return startRuntimeTelemetry(parseObservabilityConfiguration('worker', env));
}

/**
 * Shut down worker runtime telemetry without throwing or leaking raw exporter errors.
 * Returns `false` when export failed or shutdown rejected; callers must treat that
 * as a diagnostic warning rather than a business failure.
 */
export async function shutdownWorkerRuntimeTelemetry(
  telemetry: RuntimeTelemetry | undefined,
  warn?: (message: string) => void,
): Promise<boolean> {
  if (!telemetry) return true;
  try {
    const ok = await telemetry.shutdown();
    if (!ok) warn?.('Worker telemetry export failed');
    return ok;
  } catch {
    warn?.('Worker telemetry export failed');
    return false;
  }
}

export interface WorkerRuntimeLifecycleDependencies {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly startTelemetry?: (
    env: Readonly<Record<string, string | undefined>>,
  ) => Promise<RuntimeTelemetry>;
  readonly shutdownTelemetry?: (
    telemetry: RuntimeTelemetry | undefined,
    warn?: (message: string) => void,
  ) => Promise<boolean>;
  readonly warn?: (message: string) => void;
  readonly signals?: Pick<NodeJS.Process, 'once' | 'removeListener'>;
  readonly run: (context: {
    readonly telemetry: RuntimeTelemetry;
    readonly onShutdown: (handler: () => void) => void;
  }) => Promise<void>;
}

/** Remember shutdown requests and only call Temporal shutdown after run has started. */
export function createWorkerShutdownHandler(worker: { getState(): string; shutdown(): void }): {
  handler: () => void;
  wasRequested: () => boolean;
} {
  let requested = false;
  let shutdownHandedOff = false;
  return {
    handler() {
      requested = true;
      if (shutdownHandedOff || worker.getState() !== 'RUNNING') return;
      worker.shutdown();
      shutdownHandedOff = true;
    },
    wasRequested: () => requested,
  };
}

/** Do not start a Temporal worker after an early signal has requested shutdown. */
export async function runWorkerUnlessShutdownRequested(
  worker: { run(): Promise<void> },
  wasShutdownRequested: () => boolean,
): Promise<void> {
  if (!wasShutdownRequested()) await worker.run();
}

/**
 * Coordinate worker runtime telemetry startup, signal-driven shutdown, startup-failure
 * cleanup, and failure-isolated telemetry flush/shutdown.
 */
export async function runWithWorkerRuntimeTelemetry(
  dependencies: WorkerRuntimeLifecycleDependencies,
): Promise<void> {
  const env = dependencies.env ?? process.env;
  const startTelemetry = dependencies.startTelemetry ?? startWorkerRuntimeTelemetry;
  const shutdownTelemetry = dependencies.shutdownTelemetry ?? shutdownWorkerRuntimeTelemetry;
  const signalTarget = dependencies.signals ?? process;
  let telemetry: RuntimeTelemetry | undefined;
  let shutdownHandler: (() => void) | undefined;
  let signalReceived = false;
  const onSignal = (): void => {
    signalReceived = true;
    shutdownHandler?.();
  };
  signalTarget.once('SIGINT', onSignal);
  signalTarget.once('SIGTERM', onSignal);
  try {
    telemetry = await startTelemetry(env);
    await dependencies.run({
      telemetry,
      onShutdown(handler) {
        shutdownHandler = handler;
        if (signalReceived) handler();
      },
    });
  } finally {
    signalTarget.removeListener('SIGINT', onSignal);
    signalTarget.removeListener('SIGTERM', onSignal);
    await shutdownTelemetry(telemetry, dependencies.warn);
  }
}
