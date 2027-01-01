import type { RegistryRuntime } from './runtime.js';
import { createRuntimeProbeSchedule, type ProbeTarget } from './probe-schedule.js';

export interface ProbeScheduleCutoverOptions {
  runtime: Pick<RegistryRuntime, 'probeWithCompletion'>;
}

export interface ProbeScheduleCutoverConfig {
  targets: readonly ProbeTarget[];
  intervalMs: number;
}

export interface ProbeScheduleCutover {
  replace(config: ProbeScheduleCutoverConfig): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Process-local controller for replacing an active `createRuntimeProbeSchedule`.
 *
 * Callers own tenant-bound selection of approved exact-version targets and
 * cadence. This controller performs no registry reads, authorization, or live
 * service startup.
 */
export function createProbeScheduleTargetCutover(
  options: ProbeScheduleCutoverOptions,
): ProbeScheduleCutover {
  if (!options || typeof options !== 'object') {
    throw new TypeError('Invalid probe schedule cutover options');
  }
  const { runtime } = options;
  if (
    !runtime ||
    typeof runtime !== 'object' ||
    typeof runtime.probeWithCompletion !== 'function'
  ) {
    throw new TypeError('Invalid probe schedule runtime');
  }

  let current: ReturnType<typeof createRuntimeProbeSchedule> | undefined;
  let stopped = false;
  let tail: Promise<void> = Promise.resolve();

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  return {
    async replace(config) {
      if (stopped) return;
      if (!config || typeof config !== 'object') {
        throw new TypeError('Invalid probe schedule');
      }
      // Validate and snapshot the replacement before stopping the active schedule.
      const candidate = createRuntimeProbeSchedule({
        targets: config.targets,
        intervalMs: config.intervalMs,
        runtime,
      });

      return enqueue(async () => {
        if (stopped) {
          await candidate.stop();
          return;
        }
        const previous = current;
        if (previous) {
          await previous.stop();
          current = undefined;
        }
        if (stopped) {
          await candidate.stop();
          return;
        }
        current = candidate;
        candidate.start();
      });
    },

    stop() {
      stopped = true;
      return enqueue(async () => {
        const previous = current;
        if (!previous) return;
        await previous.stop();
        current = undefined;
      });
    },
  };
}
