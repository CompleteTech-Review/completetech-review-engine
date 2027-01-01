import { DEFAULT_SYNCHRONIZE_QUIET_MS } from './synchronize-window.js';
import type { SynchronizeObservation, SynchronizeState } from './synchronize-window.js';
import type { SynchronizeRecoveryCoordinator } from './synchronize-recovery.js';

/** Minimal clock and timer surface so scheduling can be driven by deterministic fake time. */
export interface SynchronizeTimerScheduler {
  nowMs(): number;
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

const systemScheduler: SynchronizeTimerScheduler = {
  nowMs: () => Date.now(),
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function timerKey(state: SynchronizeState): string {
  const { tenant, repository, pullRequest } = state.observation;
  return JSON.stringify([tenant, repository, pullRequest]);
}

/** Schedules durable coordinator decisions; it never enqueues or executes a review. */
export class SynchronizeTimerDriver {
  private readonly timers = new Map<string, { handle: unknown; order: number }>();
  private readonly active = new Set<Promise<unknown>>();
  private stopped = false;
  private shutdown?: Promise<void>;

  constructor(
    private readonly coordinator: SynchronizeRecoveryCoordinator,
    private readonly scheduler: SynchronizeTimerScheduler = systemScheduler,
  ) {}

  async observe(
    observation: SynchronizeObservation,
    quietMs = DEFAULT_SYNCHRONIZE_QUIET_MS,
  ): Promise<SynchronizeState> {
    this.ensureRunning();
    const state = await this.coordinator.observe(observation, this.scheduler.nowMs(), quietMs);
    if (!state.released) this.schedule(state);
    return state;
  }

  /** Reinstalls pending deadlines using their remaining time on the injected clock. */
  async recover(): Promise<SynchronizeState[]> {
    this.ensureRunning();
    return this.coordinator.recover((state) => this.schedule(state));
  }

  /** Prevents new callbacks, clears timers, and waits for releases already in flight. */
  async stop(): Promise<void> {
    if (this.shutdown) return this.shutdown;
    this.stopped = true;
    for (const { handle } of this.timers.values()) this.scheduler.clear(handle);
    this.timers.clear();
    this.shutdown = this.drainActiveReleases();
    return this.shutdown;
  }

  private async drainActiveReleases(): Promise<void> {
    while (this.active.size > 0) await Promise.allSettled([...this.active]);
  }

  private ensureRunning(): void {
    if (this.stopped) throw new Error('Synchronize timer driver is stopped');
  }

  private schedule(state: SynchronizeState): void {
    if (this.stopped || state.released) return;
    const key = timerKey(state);
    const prior = this.timers.get(key);
    if (prior && prior.order >= state.observation.order) return;
    if (prior) this.scheduler.clear(prior.handle);
    const handle = this.scheduler.set(
      () => {
        const scheduled = this.timers.get(key);
        const isCurrent = scheduled?.handle === handle;
        if (isCurrent) this.timers.delete(key);
        if (this.stopped) return;
        const release = this.coordinator.release(state, this.scheduler.nowMs());
        this.active.add(release);
        void release
          .then(
            (run) => {
              if (isCurrent && !run && !this.stopped && this.scheduler.nowMs() < state.deadline) {
                this.schedule(state);
              }
            },
            () => undefined,
          )
          .finally(() => {
            this.active.delete(release);
          });
      },
      Math.max(0, state.deadline - this.scheduler.nowMs()),
    );
    this.timers.set(key, { handle, order: state.observation.order });
  }
}
