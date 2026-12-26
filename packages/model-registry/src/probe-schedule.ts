import type { RegistryModelReference } from '@ctr/db';
import { validateFallbackList } from './fallback-list.js';

export interface ProbeTarget {
  tenantId: string;
  reference: RegistryModelReference;
}

export interface ProbeScheduleOptions {
  targets: readonly ProbeTarget[];
  intervalMs: number;
  probe: (
    tenantId: string,
    reference: RegistryModelReference,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

/** Trusted, process-local orchestration. The probe must enforce its own admission and cancellation. */
export function createProbeSchedule(options: ProbeScheduleOptions): {
  start(): void;
  stop(): Promise<void>;
} {
  if (
    !Array.isArray(options.targets) ||
    options.targets.length > 128 ||
    !Number.isInteger(options.intervalMs) ||
    options.intervalMs < 1 ||
    options.intervalMs > 2_147_483_647 ||
    typeof options.probe !== 'function'
  )
    throw new TypeError('Invalid probe schedule');
  const { probe, intervalMs } = options;
  const seen = new Set<string>();
  const targets = options.targets.map((target) => {
    if (
      !target ||
      typeof target.tenantId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(target.tenantId)
    )
      throw new TypeError('Invalid probe target');
    const [reference] = validateFallbackList([target.reference], [target.reference]);
    const identity = `${target.tenantId}:${reference!.modelId}:${reference!.modelVersion}`;
    if (seen.has(identity)) throw new TypeError('Duplicate probe target');
    seen.add(identity);
    return { tenantId: target.tenantId, reference: reference! };
  });
  const controller = new AbortController();
  let started = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  const run = () => {
    active = (async () => {
      for (const target of targets) {
        if (stopped) break;
        try {
          await probe(target.tenantId, target.reference, controller.signal);
        } catch {
          // The runtime owns health recording and sanitized failure reporting.
        }
      }
      if (!stopped) timer = setTimeout(run, intervalMs);
    })();
  };
  return {
    start() {
      if (started || stopped) return;
      started = true;
      run();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
      await active;
    },
  };
}
