import { describe, expect, it, vi } from 'vitest';
import { createSupersedeModelCalls } from '../src/supersede-model-calls.js';

const old = { tenantId: 'tenant', repositoryId: 'repo', pullNumber: 1, runId: 'old', headSha: 'a' };
const newer = { ...old, runId: 'new', headSha: 'b' };
const other = { ...old, tenantId: 'other' };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('supersession coordinator', () => {
  it('aborts only the exact retired run, rejects late calls, and drains before settlement', async () => {
    const settlement = vi.fn(async () => {});
    const c = createSupersedeModelCalls(settlement);
    const delayed = deferred<string>();
    const observed: AbortSignal[] = [];
    const stale = c.execute(old, (signal) => {
      observed.push(signal);
      return delayed.promise;
    });
    const next = c.execute(newer, async (signal) => {
      observed.push(signal);
      return 'new';
    });
    const foreign = c.execute(other, async (signal) => {
      observed.push(signal);
      return 'other';
    });
    expect(c.supersede(old)).toBe('cancelling');
    expect(c.supersede(old)).toBe('cancelling');
    expect(observed.map((s) => s.aborted)).toEqual([true, false, false]);
    const late = vi.fn(async () => 'late');
    await expect(c.execute(old, late)).rejects.toThrow();
    expect(late).not.toHaveBeenCalled();
    expect(c.status(old)).toBe('cancelling');
    expect(settlement).not.toHaveBeenCalled();
    await expect(next).resolves.toEqual({ kind: 'accepted', value: 'new' });
    await expect(foreign).resolves.toEqual({ kind: 'accepted', value: 'other' });
    delayed.resolve('stale');
    await expect(stale).resolves.toEqual({ kind: 'discarded' });
    await c.drained(old);
    expect(c.status(old)).toBe('cancelled');
    expect(settlement).toHaveBeenCalledOnce();
    expect(settlement).toHaveBeenCalledWith(old);
  });

  it('drains an executor that honors abort and discards its failure', async () => {
    const c = createSupersedeModelCalls(async () => {});
    const call = c.execute(
      old,
      (signal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    c.supersede(old);
    await expect(call).resolves.toEqual({ kind: 'discarded' });
    await c.drained(old);
    expect(c.status(old)).toBe('cancelled');
  });

  it('preserves the first terminal decision and propagates ordinary failures', async () => {
    const hook = vi.fn(async () => {});
    const c = createSupersedeModelCalls(hook);
    await expect(
      c.execute(old, async () => {
        throw new Error('failure');
      }),
    ).rejects.toThrow('failure');
    expect(c.complete(old)).toBe('completed');
    expect(c.supersede(old)).toBe('completed');
    await expect(c.execute(old, vi.fn())).rejects.toThrow();
    expect(hook).not.toHaveBeenCalled();
    expect(c.supersede(newer)).toBe('cancelling');
    expect(c.complete(newer)).toBe('cancelling');
    await c.drained(newer);
    expect(c.complete(newer)).toBe('cancelled');
  });

  it('does not confirm cancellation when settlement fails', async () => {
    const c = createSupersedeModelCalls(async () => {
      throw new Error('settlement failed');
    });
    c.supersede(old);
    await expect(c.drained(old)).rejects.toThrow('settlement failed');
    expect(c.status(old)).toBe('cancelling');
    expect(c.supersede(old)).toBe('cancelling');
  });

  it('refuses completion with active calls and distinguishes all binding fields', async () => {
    const c = createSupersedeModelCalls(async () => {});
    const d = deferred<string>();
    const call = c.execute(old, () => d.promise);
    expect(() => c.complete(old)).toThrow();
    for (const variant of [
      { ...old, repositoryId: 'another' },
      { ...old, pullNumber: 2 },
      { ...old, headSha: 'different' },
      newer,
      other,
    ]) {
      c.supersede(variant);
    }
    expect(c.status(old)).toBe('active');
    d.resolve('ok');
    await expect(call).resolves.toEqual({ kind: 'accepted', value: 'ok' });
    expect(c.complete(old)).toBe('completed');
  });

  it('keeps cancellation pending while the hook is pending and blocks reentrant registration', async () => {
    const settled = deferred<void>();
    const c = createSupersedeModelCalls(() => settled.promise);
    let late: Promise<unknown> | undefined;
    const call = c.execute(
      old,
      (signal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            late = c.execute(old, async () => 'unexpected');
            reject(new Error('aborted'));
          });
        }),
    );
    c.supersede(old);
    await expect(late).rejects.toThrow();
    await expect(call).resolves.toEqual({ kind: 'discarded' });
    expect(c.status(old)).toBe('cancelling');
    settled.resolve();
    await c.drained(old);
    expect(c.status(old)).toBe('cancelled');
  });

  it('rejects invalid identities without calling the executor or hook', async () => {
    const hook = vi.fn(async () => {});
    const executor = vi.fn(async () => 'unexpected');
    const c = createSupersedeModelCalls(hook);
    await expect(c.execute({ ...old, tenantId: '' }, executor)).rejects.toThrow();
    expect(() => c.supersede({ ...old, pullNumber: 0 })).toThrow();
    expect(executor).not.toHaveBeenCalled();
    expect(hook).not.toHaveBeenCalled();
  });
});
