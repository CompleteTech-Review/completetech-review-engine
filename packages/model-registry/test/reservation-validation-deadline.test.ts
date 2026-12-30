import { describe, expect, it, vi } from 'vitest';
import {
  admitReservation,
  type PreflightEvidence,
  type PreflightRequest,
  type PreflightSelection,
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
const item = <T>(value: T) => ({
  selection: { ...selection },
  checkedAt: now - 1000,
  validUntil: now + 20_000,
  value,
});
const evidence = (): PreflightEvidence => ({
  authorization: item(true),
  capabilities: item({ streaming: true, structuredOutput: true }),
  region: item(['eu']),
  spend: item({
    status: 'reserved',
    reservationRemainingMicros: 100,
    runRemainingMicros: null,
    dailyRemainingMicros: null,
    monthlyRemainingMicros: null,
  }),
  health: item('healthy'),
});
const request = { selection, operation: 'stream' as const, maxCostMicros: 10 };
const setup = (data: PreflightEvidence) => ({
  readEvidence: vi.fn(async () => data),
  reserve: vi.fn(async (_request: Readonly<PreflightRequest>) => 'reserved'),
});

describe('reservation validation deadline', () => {
  it('denies when synchronous validation crosses the deadline after a timely read', async () => {
    let elapsed = 100;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    const data = evidence();
    const validationCrossing = new Proxy(data, {
      get(target, property, receiver) {
        if (property === 'health') elapsed = 5100;
        return Reflect.get(target, property, receiver);
      },
    });
    try {
      const deps = setup(validationCrossing);
      expect(await admitReservation(request, deps)).toEqual({
        allowed: false,
        reason: 'unavailable',
      });
      expect(deps.readEvidence).toHaveBeenCalledOnce();
      expect(deps.reserve).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('treats equality with the deadline as expired', async () => {
    let elapsed = 100;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    const data = evidence();
    const validationAtBoundary = new Proxy(data, {
      get(target, property, receiver) {
        if (property === 'health') elapsed = 5100;
        return Reflect.get(target, property, receiver);
      },
    });
    try {
      const deps = setup(validationAtBoundary);
      expect(await admitReservation(request, deps)).toEqual({
        allowed: false,
        reason: 'unavailable',
      });
      expect(deps.reserve).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('returns cancelled when cancellation happens during validation', async () => {
    const controller = new AbortController();
    const data = evidence();
    const cancellingEvidence = new Proxy(data, {
      get(target, property, receiver) {
        if (property === 'health') controller.abort();
        return Reflect.get(target, property, receiver);
      },
    });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
    try {
      const deps = setup(cancellingEvidence);
      expect(await admitReservation(request, deps, controller.signal)).toEqual({
        allowed: false,
        reason: 'cancelled',
      });
      expect(deps.reserve).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('reserves while validation and final freshness checks remain within the deadline', async () => {
    let elapsed = 100;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    const data = evidence();
    const validEvidence = new Proxy(data, {
      get(target, property, receiver) {
        if (property === 'health') elapsed = 4999;
        return Reflect.get(target, property, receiver);
      },
    });
    try {
      const deps = setup(validEvidence);
      expect(await admitReservation(request, deps)).toEqual({
        allowed: true,
        reservation: 'reserved',
      });
      expect(deps.reserve).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });
});
