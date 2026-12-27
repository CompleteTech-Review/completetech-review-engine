import { describe, expect, it, vi } from 'vitest';
import type { SupersededReservationResult } from '@ctr/db';
import { createSupersessionSettlement } from '../src/supersession-settlement.js';

const old = { tenantId: 'tenant', repositoryId: 'repo', pullNumber: 1, runId: 'old', headSha: 'a' };
const newer = { ...old, runId: 'new', headSha: 'b' };
const confirmed = { ...old, outcome: 'cancelled' as const, stale: true, usageComplete: true };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function setup() {
  const verify = vi.fn(async () => confirmed);
  const settle = vi.fn(async (): Promise<SupersededReservationResult[]> => [
    { reservationId: 'r', status: 'settled', settlementId: 's', action: 'settled' as const },
  ]);
  return { verify, settle, c: createSupersessionSettlement({ verify, settle }) };
}

describe('supersession settlement', () => {
  it('waits for calls to drain, coalesces notices, and leaves another head intact', async () => {
    const { c, verify, settle } = setup();
    const callDone = deferred<string>();
    const stale = c.execute(old, () => callDone.promise);
    const nextDone = deferred<string>();
    const next = c.execute(newer, () => nextDone.promise);
    const first = c.supersede(old);
    const duplicate = c.supersede(old);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    callDone.resolve('late');
    await expect(stale).resolves.toEqual({ kind: 'discarded' });
    expect((await first).kind).toBe('settled');
    expect((await duplicate).kind).toBe('settled');
    expect(settle).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledWith({
      tenantId: 'tenant',
      runId: 'old',
      headSha: 'a',
      usageComplete: true,
    });
    nextDone.resolve('current');
    await expect(next).resolves.toEqual({ kind: 'accepted', value: 'current' });
  });

  it('refuses uncertain, incomplete, changed and foreign confirmations without settlement', async () => {
    for (const result of [
      { ...confirmed, outcome: 'unknown' },
      { ...confirmed, outcome: 'completed' },
      { ...confirmed, stale: false },
      { ...confirmed, usageComplete: false },
      { ...confirmed, tenantId: 'other' },
      { ...confirmed, runId: 'other' },
      { ...confirmed, headSha: 'other' },
      { ...confirmed, repositoryId: 'other' },
      { ...confirmed, pullNumber: 2 },
    ]) {
      const { c, verify, settle } = setup();
      verify.mockResolvedValueOnce(result as typeof confirmed);
      expect((await c.supersede(old)).kind).toBe('pending');
      expect(settle).not.toHaveBeenCalled();
    }
  });

  it('does not settle before verification and refuses retry without supersession', async () => {
    const { c, verify, settle } = setup();
    expect((await c.retry(old)).kind).toBe('pending');
    expect(verify).not.toHaveBeenCalled();
    const confirmation = deferred<typeof confirmed>();
    verify.mockReturnValueOnce(confirmation.promise);
    const operation = c.supersede(old);
    await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce());
    expect(settle).not.toHaveBeenCalled();
    confirmation.resolve(confirmed);
    expect((await operation).kind).toBe('settled');
  });

  it('preserves completed runs without calling the adapter', async () => {
    const { c, verify, settle } = setup();
    expect(c.complete(old)).toBe('completed');
    expect(await c.supersede(old)).toEqual({ kind: 'completed' });
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it('does not reconcile an active retry when supersession starts in the same turn', async () => {
    const { c, verify, settle } = setup();
    const callDone = deferred<string>();
    const call = c.execute(old, () => callDone.promise);
    const retry = c.retry(old);
    const supersession = c.supersede(old);

    expect(await retry).toEqual({ kind: 'pending' });
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();

    callDone.resolve('late');
    await expect(call).resolves.toEqual({ kind: 'discarded' });
    expect((await supersession).kind).toBe('settled');
    expect(verify).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledOnce();
  });

  it('retries a failed settlement without dispatching calls and coalesces concurrent retries', async () => {
    const { c, settle } = setup();
    settle.mockRejectedValueOnce(new Error('ambiguous commit'));
    expect((await c.supersede(old)).kind).toBe('pending');
    const executor = vi.fn(async () => 'unexpected');
    await expect(c.execute(old, executor)).rejects.toThrow();
    const [one, two] = await Promise.all([c.retry(old), c.retry(old)]);
    expect(one.kind).toBe('settled');
    expect(two.kind).toBe('settled');
    expect(settle).toHaveBeenCalledTimes(2);
    expect(executor).not.toHaveBeenCalled();
  });

  it('reports reconciliation for closed reservations without settlements and verifier failures', async () => {
    const { c, settle } = setup();
    settle.mockResolvedValueOnce([
      { reservationId: 'r', status: 'released', settlementId: null, action: 'already_closed' },
    ]);
    expect((await c.supersede(old)).kind).toBe('pending');
    const second = setup();
    second.verify.mockRejectedValueOnce(new Error('unavailable'));
    expect((await second.c.supersede(old)).kind).toBe('pending');
    expect(second.settle).not.toHaveBeenCalled();
  });
});
