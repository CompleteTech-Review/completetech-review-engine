// One shared, bounded refresher for every expanded repository panel in a dashboard.
//
// Each cycle makes two session checks and at most MAX_PANELS_PER_CYCLE review requests, however
// many panels are open. A cycle starts at least REFRESH_INTERVAL_MS after the previous one
// finished. Browser tabs of the same tenant share that pacing and any backoff using Web Locks
// and local storage. Only timing, failure counts and temporary tab IDs are shared.
export const REFRESH_INTERVAL_MS = 15_000;
export const MAX_PANELS_PER_CYCLE = 3;
export const MAX_BACKOFF_MS = 5 * 60_000;
export const MAX_RETRY_AFTER_MS = 60 * 60_000;
// A tab that dies in the middle of a cycle releases the other tabs after this long.
const LEASE_MS = 60_000;

/** The service is rate limited or unavailable: stop all requests until the delay has passed. */
export class RefreshBackoff extends Error {
  constructor(readonly retryAfterMs?: number) {
    super('refresh must back off');
    this.name = 'RefreshBackoff';
  }
}

/** Reads a Retry-After header, in seconds or as a date. Returns undefined when absent or invalid. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  const ms = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS) : undefined;
}

function backoffDelay(failures: number): number {
  return failures <= 0
    ? REFRESH_INTERVAL_MS
    : Math.min(REFRESH_INTERVAL_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
}

export interface RefreshPanel {
  /** Fetch the panel's data. Return a function that shows it once access has been rechecked. */
  load(signal: AbortSignal): Promise<() => void>;
  /** Show that this panel could not be refreshed. */
  fail(): void;
}

export interface ReviewRefresher {
  add(id: string, panel: RefreshPanel): () => void;
  stop(): void;
}

export interface ReviewRefresherOptions {
  tenantId: string;
  /** One authorization check, run before and after the review requests of a cycle. */
  checkSession(signal: AbortSignal): Promise<void>;
  /** False once the dashboard is hidden, replaced or expired. Nothing more is requested then. */
  valid(): boolean;
  /** Called after a cycle whose session checks both passed. */
  recovered?(): void;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | undefined;
  now?: () => number;
}

interface Gate {
  at: number;
  failures: number;
  owner: string;
  waiting: string[];
}

function reviewSignal(cycle: AbortSignal, panel: AbortSignal) {
  const signals = [cycle, panel];
  if (typeof AbortSignal.any === 'function') return { signal: AbortSignal.any(signals) };

  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const signal of signals) {
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort);
  }
  return {
    signal: controller.signal,
    dispose() {
      for (const signal of signals) signal.removeEventListener('abort', abort);
    },
  };
}

let counter = 0;

export function createReviewRefresher(options: ReviewRefresherOptions): ReviewRefresher {
  const clock = options.now ?? Date.now;
  const key = `ctr-review-refresh:${options.tenantId}`;
  const id = `${++counter}-${Math.random().toString(36).slice(2)}`;
  const panels = new Map<
    string,
    { panel: RefreshPanel; cancel: AbortController; attempted: boolean; isolate: boolean }
  >();
  let storage = options.storage;
  const locks = typeof window !== 'undefined' ? window.navigator.locks : undefined;
  let local: Gate = { at: 0, failures: 0, owner: '', waiting: [] };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let running = false;
  let stopped = false;
  let arrivalsSinceCycle = 0;

  const read = (): Gate => {
    try {
      const value: unknown = JSON.parse(storage?.getItem(key) ?? 'null');
      if (value && typeof value === 'object') {
        const { at, failures, owner, waiting } = value as Record<string, unknown>;
        if (
          typeof at === 'number' &&
          Number.isFinite(at) &&
          typeof failures === 'number' &&
          Number.isSafeInteger(failures) &&
          failures >= 0 &&
          typeof owner === 'string'
        )
          return {
            at: Math.min(at, clock() + MAX_RETRY_AFTER_MS),
            failures,
            owner,
            waiting: Array.isArray(waiting)
              ? waiting.filter((item): item is string => typeof item === 'string')
              : [],
          };
      }
    } catch {
      // Unreadable or unavailable storage: fall back to this tab's own record.
    }
    return local;
  };
  const write = (gate: Gate) => {
    local = gate;
    try {
      storage?.setItem(key, JSON.stringify(gate));
    } catch {
      // Never let an old readable record mask subsequent local writes.
      storage = undefined;
    }
  };
  const arm = (delay: number) => {
    clearTimeout(timer);
    timer = undefined;
    if (stopped || running || panels.size === 0) return;
    timer = setTimeout(() => void tick(), Math.max(0, delay));
  };

  // Keep the lock until the final deadline is stored. Without Web Locks the
  // storage lease is best effort, including when access to locks is denied.
  async function exclusive(run: () => Promise<void>) {
    if (locks) {
      let entered = false;
      try {
        await locks.request(key, () => {
          entered = true;
          return run();
        });
        return;
      } catch (error) {
        if (entered) throw error;
      }
    }
    await run();
  }

  function leaveQueue() {
    void exclusive(async () => {
      if (!stopped && panels.size > 0) return;
      const gate = read();
      if (gate.waiting.includes(id))
        write({ ...gate, waiting: gate.waiting.filter((tab) => tab !== id) });
    });
  }

  async function tick() {
    timer = undefined;
    if (stopped || running || panels.size === 0 || !options.valid()) return;
    running = true;
    let next = 0;
    try {
      await exclusive(async () => {
        if (stopped || panels.size === 0 || !options.valid()) return;
        const gate = read();
        const start = clock();
        // Give the oldest waiter first refusal, with a short grace period
        // so a window that disappeared cannot block the queue.
        const ahead = gate.waiting[0] && gate.waiting[0] !== id;
        const opening = gate.at + (ahead ? 1000 : 0);
        if (opening > start) {
          if (!gate.waiting.includes(id) && gate.owner !== id)
            write({ ...gate, waiting: [...gate.waiting, id] });
          next = Math.min((gate.at > start ? gate.at : opening) - start, REFRESH_INTERVAL_MS);
          return;
        }
        const waiting = gate.waiting.slice(ahead ? 1 : 0).filter((tab) => tab !== id);
        write({ at: start + LEASE_MS, failures: gate.failures, owner: id, waiting });
        if (read().owner !== id) {
          next = 1000;
          return;
        }
        await cycle(gate.failures);
        next = Math.max(0, read().at - clock());
      });
    } finally {
      running = false;
      if (options.valid()) arm(next);
    }
  }

  async function cycle(failures: number) {
    const current = new AbortController();
    controller = current;

    let delay = REFRESH_INTERVAL_MS;
    try {
      await options.checkSession(current.signal);
      if (current.signal.aborted || !options.valid()) return;
      // Chosen after the first check, so panels opened meanwhile join this cycle.
      // Reserve one turn for a first read, then rotate loaded panels; fill unused
      // turns from either group so small queues still use the full request budget.
      const entries = [...panels.entries()];
      const fresh = entries.filter(([, entry]) => !entry.attempted);
      const repeated = entries.filter(([, entry]) => entry.attempted);
      const sustainedArrivals = arrivalsSinceCycle >= MAX_PANELS_PER_CYCLE && repeated.length > 0;
      arrivalsSinceCycle = 0;
      const freshTurns = Math.min(fresh.length, sustainedArrivals ? 1 : MAX_PANELS_PER_CYCLE);
      const repeatedTurns = Math.min(repeated.length, MAX_PANELS_PER_CYCLE - freshTurns);
      const remainingTurns = MAX_PANELS_PER_CYCLE - freshTurns - repeatedTurns;
      const batch = [
        ...fresh.slice(0, freshTurns),
        ...repeated.slice(0, repeatedTurns),
        ...fresh.slice(freshTurns, freshTurns + remainingTurns),
      ];
      if (batch.length === 0) return;
      const shown: Array<() => void> = [];
      let failed = false;
      for (const [panelId, entry] of batch) {
        if (current.signal.aborted || !options.valid()) return;
        if (panels.get(panelId) !== entry) continue;
        // Retry a refused repository alone so it cannot repeatedly prevent
        // other results from reaching the closing session check.
        if (entry.isolate && (shown.length || failed)) break;
        const alone = entry.isolate;
        panels.delete(panelId);
        panels.set(panelId, entry);
        entry.attempted = true;
        const { signal, dispose } = reviewSignal(current.signal, entry.cancel.signal);
        try {
          const show = await entry.panel.load(signal);
          entry.isolate = false;
          shown.push(() => {
            if (panels.get(panelId) === entry) show();
          });
        } catch (error) {
          if (signal.aborted) continue;
          if (error instanceof RefreshBackoff) {
            entry.isolate = true;
            throw error;
          }
          if (!options.valid()) return;
          failed = true;
          entry.panel.fail();
        } finally {
          dispose?.();
        }
        if (alone) break;
      }
      if (current.signal.aborted || !options.valid()) return;
      await options.checkSession(current.signal);
      if (current.signal.aborted || !options.valid()) return;
      for (const show of shown) show();
      options.recovered?.();
      failures = failed ? failures + 1 : 0;
      delay = backoffDelay(failures);
    } catch (error) {
      if (current.signal.aborted) return;
      // One refused request stands for all of them: stop asking until the delay has passed.
      failures++;
      delay = Math.max(
        error instanceof RefreshBackoff ? (error.retryAfterMs ?? 0) : 0,
        backoffDelay(failures),
      );
      if (options.valid()) {
        for (const entry of panels.values()) entry.panel.fail();
      }
    } finally {
      if (controller === current) controller = undefined;
      const latest = read();
      if (latest.owner === id) write({ ...latest, at: clock() + delay, failures });
    }
  }

  return {
    add(panelId, panel) {
      arrivalsSinceCycle++;
      panels.get(panelId)?.cancel.abort();
      const entry = { panel, cancel: new AbortController(), attempted: false, isolate: false };
      panels.set(panelId, entry);
      // Start at once when the shared pacing allows it, otherwise wait for it.
      clearTimeout(timer);
      timer = undefined;
      void tick();
      return () => {
        if (panels.get(panelId) !== entry) return;
        panels.delete(panelId);
        entry.cancel.abort();
        if (panels.size === 0) {
          clearTimeout(timer);
          timer = undefined;
          controller?.abort();
          controller = undefined;
          leaveQueue();
        }
      };
    },
    stop() {
      stopped = true;
      leaveQueue();
      clearTimeout(timer);
      timer = undefined;
      controller?.abort();
      controller = undefined;
    },
  };
}
