/** Trusted, already-authorized identity of one review run. */
export type ModelCallRun = {
  tenantId: string;
  repositoryId: string;
  pullNumber: number;
  runId: string;
  headSha: string;
};
type Status = 'active' | 'completed' | 'cancelling' | 'cancelled';
type Entry = {
  binding: ModelCallRun;
  status: Status;
  calls: Set<AbortController>;
  drain?: Promise<void>;
  waiters: Set<() => void>;
};

/** Process-local coordinator; the caller authenticates observations and owns durable settlement. */
export function createSupersedeModelCalls(onDrain: (binding: ModelCallRun) => Promise<void>) {
  const entries = new Map<string, Entry>();
  function entry(input: ModelCallRun): Entry {
    const { tenantId, repositoryId, pullNumber, runId, headSha } = input;
    if (
      ![tenantId, repositoryId, runId, headSha].every(
        (v) => typeof v === 'string' && v.length > 0,
      ) ||
      !Number.isSafeInteger(pullNumber) ||
      pullNumber <= 0
    )
      throw new Error('Invalid model call run');
    const key = JSON.stringify([tenantId, repositoryId, pullNumber, runId, headSha]);
    let found = entries.get(key);
    if (!found) {
      found = {
        binding: Object.freeze({ tenantId, repositoryId, pullNumber, runId, headSha }),
        status: 'active',
        calls: new Set(),
        waiters: new Set(),
      };
      entries.set(key, found);
    }
    return found;
  }
  function settle(e: Entry) {
    if (e.status !== 'cancelling' || e.calls.size || e.drain) return;
    e.drain = Promise.resolve()
      .then(() => onDrain(e.binding))
      .then(() => {
        e.status = 'cancelled';
      });
    // The explicit drained() promise retains the failure even if nobody is waiting yet.
    void e.drain.catch(() => {});
    for (const notify of e.waiters) notify();
    e.waiters.clear();
  }
  return {
    async execute<T>(
      binding: ModelCallRun,
      executor: (signal: AbortSignal) => Promise<T>,
    ): Promise<{ kind: 'accepted'; value: T } | { kind: 'discarded' }> {
      const e = entry(binding);
      if (e.status !== 'active') throw new Error('Model call run is terminal');
      const controller = new AbortController();
      e.calls.add(controller);
      try {
        const value = await executor(controller.signal);
        return e.status === 'active' ? { kind: 'accepted', value } : { kind: 'discarded' };
      } catch (error) {
        if (e.status !== 'active') return { kind: 'discarded' };
        throw error;
      } finally {
        e.calls.delete(controller);
        settle(e);
      }
    },
    supersede(binding: ModelCallRun): Status {
      const e = entry(binding);
      if (e.status === 'active') {
        e.status = 'cancelling';
        for (const call of e.calls) call.abort();
        settle(e);
      }
      return e.status;
    },
    complete(binding: ModelCallRun): Status {
      const e = entry(binding);
      if (e.status === 'active') {
        if (e.calls.size) throw new Error('Model calls are still active');
        e.status = 'completed';
      }
      return e.status;
    },
    status(binding: ModelCallRun): Status {
      return entry(binding).status;
    },
    async drained(binding: ModelCallRun): Promise<void> {
      const e = entry(binding);
      if (e.status !== 'cancelling' && e.status !== 'cancelled')
        throw new Error('Run is not superseded');
      // Wait for all calls without treating an abort request as confirmation.
      while (!e.drain) await new Promise<void>((resolve) => e.waiters.add(resolve));
      await e.drain;
    },
  };
}
