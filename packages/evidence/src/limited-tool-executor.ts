import type { ToolPackExecution, ToolPackPorts } from './tool-pack-runner.js';

export type ResourceLimit = 'cpu' | 'memory' | 'filesystem' | 'elapsed';

/** Caller supplied budgets; this adapter does not choose production values. */
export interface ResourceLimitBudgets {
  readonly cpuMillis: number;
  readonly memoryBytes: number;
  readonly filesystemBytes: number;
  readonly elapsedMilliseconds: number;
}

export interface TrustedIsolationRunner {
  run(
    input: ToolPackExecution,
    budgets: ResourceLimitBudgets,
    signal?: AbortSignal,
  ): Promise<{
    /** True only when the isolation layer positively confirms normal completion. */
    readonly completed: boolean;
    readonly violations: readonly ResourceLimit[];
    readonly report?: Uint8Array;
    /** Optional bounded diagnostic metadata; must not contain tool output. */
    readonly reason?: string;
  }>;
}

export interface LimitedToolPackExecutorOptions {
  readonly runner: TrustedIsolationRunner;
  readonly budgets: ResourceLimitBudgets;
}

const MAX_FAILURE_REASON_LENGTH = 160;
const validLimits = new Set<ResourceLimit>(['cpu', 'memory', 'filesystem', 'elapsed']);

function boundedReason(reason: unknown, fallback: string): string {
  if (typeof reason !== 'string' || reason.length === 0) return fallback;
  return Array.from(reason, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : character;
  })
    .join('')
    .slice(0, MAX_FAILURE_REASON_LENGTH);
}

function validBudgets(budgets: ResourceLimitBudgets): boolean {
  return (
    Number.isFinite(budgets.cpuMillis) &&
    budgets.cpuMillis > 0 &&
    Number.isFinite(budgets.memoryBytes) &&
    budgets.memoryBytes > 0 &&
    Number.isFinite(budgets.filesystemBytes) &&
    budgets.filesystemBytes > 0 &&
    Number.isFinite(budgets.elapsedMilliseconds) &&
    budgets.elapsedMilliseconds > 0
  );
}

/** Adapts a trusted isolation result to the ordinary tool pack execution contract. */
export function createLimitedToolPackExecutor({
  runner,
  budgets,
}: LimitedToolPackExecutorOptions): ToolPackPorts['execute'] {
  if (!runner || typeof runner.run !== 'function') throw new TypeError('Invalid isolation runner');
  if (!validBudgets(budgets)) throw new RangeError('Invalid resource budgets');
  const fixedBudgets = Object.freeze({ ...budgets });

  return async (input, signal) => {
    if (signal?.aborted) return { status: 'failed', reason: 'cancelled' };
    try {
      const outcome = await runner.run(input, fixedBudgets, signal);
      if (signal?.aborted) return { status: 'failed', reason: 'cancelled' };
      if (!outcome || outcome.completed !== true)
        return { status: 'failed', reason: boundedReason(outcome?.reason, 'incomplete') };
      if (!Array.isArray(outcome.violations) || outcome.violations.length > 0) {
        const known = Array.isArray(outcome.violations)
          ? outcome.violations.filter((limit) => validLimits.has(limit))
          : [];
        const reason = known.length > 0 ? `limit_exceeded:${known.join(',')}` : 'invalid_outcome';
        return { status: 'failed', reason };
      }
      if (
        !(outcome.report instanceof Uint8Array) ||
        outcome.report.byteLength === 0 ||
        outcome.report.byteLength > input.maxReportBytes
      )
        return { status: 'failed', reason: 'invalid_report' };
      return { status: 'succeeded', report: outcome.report };
    } catch {
      return { status: 'failed', reason: 'runner_failure' };
    }
  };
}
