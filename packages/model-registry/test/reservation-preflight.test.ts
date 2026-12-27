import { describe, expect, it, vi } from 'vitest';
import {
  admitReservation,
  type PreflightEvidence,
  type PreflightSelection,
  type PreflightRequest,
} from '../src/reservation-preflight.js';

const now = Date.now();
const selection: PreflightSelection = {
  tenantId: 'tenant',
  connectionId: 'connection',
  connectionVersion: 1,
  providerId: 'mock',
  modelId: 'model',
  modelVersion: 1,
  modelAlias: 'alias',
  region: 'eu',
};
const wrap = <T>(value: T) => ({
  selection: { ...selection },
  checkedAt: now - 1000,
  validUntil: now + 20_000,
  value,
});
const evidence = (): PreflightEvidence => ({
  authorization: wrap(true),
  capabilities: wrap({ streaming: true, structuredOutput: true }),
  region: wrap(['eu']),
  spend: wrap({
    status: 'reserved',
    reservationRemainingMicros: 100,
    runRemainingMicros: null,
    dailyRemainingMicros: null,
    monthlyRemainingMicros: null,
  }),
  health: wrap('healthy'),
});
const request = { selection, operation: 'stream' as const, maxCostMicros: 10 };
const setup = (data = evidence()) => ({
  readEvidence: vi.fn(async () => data),
  reserve: vi.fn(async (_request: Readonly<PreflightRequest>) => 'reserved'),
});

describe('reservation preflight', () => {
  it('invokes the reservation exactly once after all checks pass', async () => {
    const deps = setup();
    expect(await admitReservation(request, deps)).toEqual({
      allowed: true,
      reservation: 'reserved',
    });
    expect(deps.reserve).toHaveBeenCalledOnce();
    expect(deps.reserve.mock.calls[0]?.[0]).toEqual(request);
  });
  it.each(['authorization', 'capabilities', 'region', 'spend', 'health'] as const)(
    'denies failed %s without reserving',
    async (kind) => {
      const data = evidence();
      if (kind === 'authorization') data.authorization = wrap(false);
      if (kind === 'capabilities')
        data.capabilities = wrap({ streaming: false, structuredOutput: true });
      if (kind === 'region') data.region = wrap(['us']);
      if (kind === 'spend')
        data.spend = wrap({ ...data.spend.value, reservationRemainingMicros: 0 });
      if (kind === 'health') data.health = wrap('unhealthy');
      const deps = setup(data);
      expect(await admitReservation(request, deps)).toEqual({ allowed: false, reason: kind });
      expect(deps.reserve).not.toHaveBeenCalled();
    },
  );
  it.each(['authorization', 'capabilities', 'region', 'spend', 'health'] as const)(
    'rejects missing, stale and mismatched %s evidence',
    async (kind) => {
      for (const change of ['missing', 'stale', 'tenant', 'route'] as const) {
        const data = evidence();
        if (change === 'missing') delete (data as unknown as Record<string, unknown>)[kind];
        else if (change === 'stale') data[kind].validUntil = now - 1;
        else if (change === 'tenant') data[kind].selection.tenantId = 'other';
        else data[kind].selection.modelVersion = 2;
        const deps = setup(data);
        expect(await admitReservation(request, deps)).toEqual({ allowed: false, reason: kind });
        expect(deps.reserve).not.toHaveBeenCalled();
      }
    },
  );
  it('requires fresh evidence after a route changes', async () => {
    const deps = setup();
    expect(
      await admitReservation({ ...request, selection: { ...selection, region: 'us' } }, deps),
    ).toEqual({ allowed: false, reason: 'authorization' });
    expect(deps.reserve).not.toHaveBeenCalled();
  });
  it('fails closed on dependency failure and cancellation', async () => {
    const deps = setup();
    deps.readEvidence.mockRejectedValueOnce(new Error('private detail'));
    expect(await admitReservation(request, deps)).toEqual({
      allowed: false,
      reason: 'unavailable',
    });
    const controller = new AbortController();
    controller.abort();
    expect(await admitReservation(request, deps, controller.signal)).toEqual({
      allowed: false,
      reason: 'cancelled',
    });
    expect(deps.reserve).not.toHaveBeenCalled();
  });
  it('does not reserve after cancellation while evidence is in flight', async () => {
    const deps = setup();
    const controller = new AbortController();
    deps.readEvidence.mockImplementationOnce(async () => {
      controller.abort();
      return evidence();
    });
    expect(await admitReservation(request, deps, controller.signal)).toEqual({
      allowed: false,
      reason: 'cancelled',
    });
    expect(deps.reserve).not.toHaveBeenCalled();
  });
  it('returns a bounded failure if reservation fails', async () => {
    const deps = setup();
    deps.reserve.mockRejectedValueOnce(new Error('private detail'));
    expect(await admitReservation(request, deps)).toEqual({
      allowed: false,
      reason: 'unavailable',
    });
  });
  it('checks structured output capability for invocation', async () => {
    const data = evidence();
    data.capabilities.value.structuredOutput = false;
    const deps = setup(data);
    expect(
      await admitReservation(
        { ...request, operation: 'invoke', requireStructuredOutput: true },
        deps,
      ),
    ).toEqual({ allowed: false, reason: 'capabilities' });
    expect(deps.reserve).not.toHaveBeenCalled();
  });
  it('keeps concurrent requests independent and delegates atomic admission', async () => {
    const deps = setup();
    const results = await Promise.all([
      admitReservation(request, deps),
      admitReservation(request, deps),
    ]);
    expect(results).toEqual([
      { allowed: true, reservation: 'reserved' },
      { allowed: true, reservation: 'reserved' },
    ]);
    expect(deps.reserve).toHaveBeenCalledTimes(2);
  });
  it('cancels an unresponsive evidence read without reserving', async () => {
    const deps = setup();
    deps.readEvidence.mockImplementationOnce(() => new Promise(() => {}));
    const controller = new AbortController();
    const pending = admitReservation(request, deps, controller.signal);
    await Promise.resolve();
    controller.abort();
    expect(await pending).toEqual({ allowed: false, reason: 'cancelled' });
    expect(deps.reserve).not.toHaveBeenCalled();
  });
  it('denies evidence returned at the deadline even if the timer has not fired', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValue(5100);
    try {
      const deps = setup();
      expect(await admitReservation(request, deps)).toEqual({
        allowed: false,
        reason: 'unavailable',
      });
      expect(deps.reserve).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });
  it.each(['authorization', 'capabilities', 'region', 'spend', 'health'] as const)(
    'denies %s when the clock rolls back before its check time',
    async (kind) => {
      const data = evidence();
      data[kind].checkedAt = now;
      const clock = vi
        .spyOn(Date, 'now')
        .mockReturnValueOnce(now)
        .mockReturnValue(now - 1);
      try {
        const deps = setup(data);
        expect(await admitReservation(request, deps)).toEqual({ allowed: false, reason: kind });
        expect(deps.reserve).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }
    },
  );
  it.each(['authorization', 'capabilities', 'region', 'spend', 'health'] as const)(
    'denies when the earliest %s deadline is reached at the final check',
    async (kind) => {
      const data = evidence();
      data[kind].validUntil = now + 1;
      const clock = vi
        .spyOn(Date, 'now')
        .mockReturnValueOnce(now)
        .mockReturnValue(now + 1);
      try {
        const deps = setup(data);
        expect(await admitReservation(request, deps)).toEqual({ allowed: false, reason: kind });
        expect(deps.reserve).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }
    },
  );
  it('uses one final clock reading for both bounds of the evidence window', async () => {
    const data = evidence();
    data.health.checkedAt = now;
    data.authorization.validUntil = now + 1;
    const clock = vi
      .spyOn(Date, 'now')
      .mockReturnValueOnce(now)
      .mockReturnValueOnce(now)
      .mockReturnValue(now + 1);
    try {
      const deps = setup(data);
      expect(await admitReservation(request, deps)).toEqual({
        allowed: true,
        reservation: 'reserved',
      });
      expect(clock).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });
});
