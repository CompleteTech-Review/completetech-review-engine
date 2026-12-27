import type { RegistryModelReference } from '@ctr/db';
import type { RegistryRuntime } from './runtime.js';
import { snapshotModelReference } from './fallback-list.js';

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

/** Trusted orchestration. The probe must enforce admission and settle only after its work finishes. */
export function createProbeSchedule(options: ProbeScheduleOptions): {
  start(): void;
  stop(): Promise<void>;
} {
  const { targets: inputs, intervalMs, probe } = options;
  if (!Array.isArray(inputs)) throw new TypeError('Invalid probe schedule');
  const count = inputs.length;
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > 128 ||
    !Number.isInteger(intervalMs) ||
    intervalMs < 1 ||
    intervalMs > 2_147_483_647 ||
    typeof probe !== 'function'
  )
    throw new TypeError('Invalid probe schedule');
  const seen = new Set<string>();
  const targets: ProbeTarget[] = [];
  for (let i = 0; i < count; i++) {
    const target = inputs[i];
    if (!target) throw new TypeError('Invalid probe target');
    const { tenantId } = target;
    if (
      typeof tenantId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(tenantId)
    )
      throw new TypeError('Invalid probe target');
    const reference = snapshotModelReference(target.reference);
    const identity = `${tenantId}:${reference.modelId}:${reference.modelVersion}`;
    if (seen.has(identity)) throw new TypeError('Duplicate probe target');
    seen.add(identity);
    targets.push({ tenantId, reference });
  }
  const controller = new AbortController();
  let started = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  const run = () => {
    // Publish the cycle promise before any probe can synchronously call stop().
    active = Promise.resolve().then(async () => {
      for (const target of targets) {
        if (stopped) break;
        try {
          await probe(target.tenantId, target.reference, controller.signal);
        } catch {
          // The runtime owns health recording and sanitized failure reporting.
        }
      }
      if (!stopped) timer = setTimeout(run, intervalMs);
    });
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

/** Bind scheduled probes to the runtime's admission and tracked cleanup path. */
export function createRuntimeProbeSchedule(options: {
  targets: readonly ProbeTarget[];
  intervalMs: number;
  runtime: Pick<RegistryRuntime, 'probeWithCompletion'>;
}): ReturnType<typeof createProbeSchedule> {
  const { runtime, targets, intervalMs } = options;
  return createProbeSchedule({
    targets,
    intervalMs,
    probe: async (tenantId, reference, signal) => {
      const { result, completion } = runtime.probeWithCompletion(tenantId, reference, signal);
      try {
        await result;
      } finally {
        await completion;
      }
    },
  });
}
