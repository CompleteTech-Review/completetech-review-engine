import { describe, expect, it } from 'vitest';
import { calculateTrialCapacityWindow } from '../src/trial-capacity-window.js';

const day = 24 * 60 * 60 * 1000;
const start = Date.UTC(2026, 0, 1);
const trial = {
  customerId: 'customer',
  productId: 'product',
  installationId: 'first',
  startedAt: start,
  cancelledAt: null,
  convertedAt: null,
};
const input = {
  customerId: 'customer',
  productId: 'product',
  installationId: 'second',
  history: { complete: true, verified: true, trials: [trial] },
  planCap: 10,
  usage: 3,
  now: start + day,
} as const;

describe('trial capacity window', () => {
  it('finds the same customer and product across installations', () => {
    expect(calculateTrialCapacityWindow(input)).toEqual({
      status: 'active',
      eligible: false,
      remaining: 7,
      endsAt: start + 14 * day,
    });
  });
  it('allows a different product and customer when history is complete', () => {
    expect(calculateTrialCapacityWindow({ ...input, productId: 'other' })).toEqual({
      status: 'eligible',
      eligible: true,
      remaining: 0,
      endsAt: null,
    });
    expect(calculateTrialCapacityWindow({ ...input, customerId: 'other' }).eligible).toBe(true);
  });
  it('does not infer eligibility from missing or unverified history', () => {
    for (const history of [
      null,
      undefined,
      { complete: false, verified: true, trials: [] },
      { complete: true, verified: false, trials: [] },
    ]) {
      expect(calculateTrialCapacityWindow({ ...input, history })).toEqual({
        status: 'history_unavailable',
        eligible: false,
        remaining: 0,
        endsAt: null,
      });
    }
  });
  it('expires at the exact 14-day boundary', () => {
    expect(calculateTrialCapacityWindow({ ...input, now: start + 14 * day - 1 }).status).toBe(
      'active',
    );
    expect(calculateTrialCapacityWindow({ ...input, now: start + 14 * day })).toEqual({
      status: 'expired',
      eligible: false,
      remaining: 0,
      endsAt: start + 14 * day,
    });
  });
  it('stops at cancellation or confirmed conversion without granting paid access', () => {
    for (const [field, status] of [
      ['cancelledAt', 'cancelled'],
      ['convertedAt', 'converted'],
    ] as const) {
      const history = { ...input.history, trials: [{ ...trial, [field]: start + day }] };
      expect(calculateTrialCapacityWindow({ ...input, history, now: start + day - 1 }).status).toBe(
        'active',
      );
      expect(calculateTrialCapacityWindow({ ...input, history })).toEqual({
        status,
        eligible: false,
        remaining: 0,
        endsAt: start + day,
      });
    }
  });
  it('clamps exact and over-cap usage to zero', () => {
    for (const usage of [10, 11]) {
      expect(calculateTrialCapacityWindow({ ...input, usage })).toEqual({
        status: 'exhausted',
        eligible: false,
        remaining: 0,
        endsAt: start + 14 * day,
      });
    }
  });
  it('rejects invalid, ambiguous, or inconsistent inputs', () => {
    for (const invalid of [
      { ...input, usage: -1 },
      { ...input, planCap: 1.5 },
      { ...input, now: NaN },
      { ...input, customerId: '' },
      { ...input, history: { ...input.history, trials: [trial, trial] } },
      {
        ...input,
        history: { ...input.history, trials: [{ ...trial, startedAt: start + 2 * day }] },
      },
      { ...input, history: { ...input.history, trials: [{ ...trial, cancelledAt: start - 1 }] } },
      {
        ...input,
        history: {
          ...input.history,
          trials: [{ ...trial, cancelledAt: start, convertedAt: start }],
        },
      },
    ])
      expect(() => calculateTrialCapacityWindow(invalid)).toThrow();
  });
});
