import { describe, expect, it } from 'vitest';
import { reviewQueueLeaseRenewalCount } from '../src/queue-lease-renewal-count.js';

const queue = {
  scope: 'billing',
  name: 'invoices',
  revision: 'queue@head02',
  location: { file: 'queues.yaml', line: 12 },
};
const consumer = (name: string, overrides: Record<string, unknown> = {}) => ({
  scope: 'billing',
  name,
  revision: 'queue@head02',
  location: { file: 'consumers.yaml', line: 20 },
  initialVisibilityMilliseconds: 10_000,
  renewalIntervalMilliseconds: 4_000,
  replacementVisibilityMilliseconds: 10_000,
  maximumSuccessfulRenewals: 2,
  workHorizonMilliseconds: 20_000,
  expirationBoundary: 'expired',
  ...overrides,
});
const review = (consumers: unknown[] = [consumer('invoice-worker')]) =>
  reviewQueueLeaseRenewalCount({ queue, consumers });

describe('offline queue lease renewal count', () => {
  it('reports only newly lost configured coverage with a shorter replacement lease', () => {
    expect(
      review([
        consumer('short-replacement', {
          initialVisibilityMilliseconds: 5_000,
          renewalIntervalMilliseconds: 4_000,
          replacementVisibilityMilliseconds: 2_000,
          maximumSuccessfulRenewals: 3,
          workHorizonMilliseconds: 10_000,
        }),
      ]).observations[0],
    ).toMatchObject({
      code: 'configured-coverage-loss',
      successfulRenewals: '1',
      configuredCoverageMilliseconds: '6000',
      newlyLostCoverageMilliseconds: '4000',
      evidenceLevel: 'model_inferred',
    });
  });

  it('does not renew when the first renewal comes after initial expiration', () => {
    expect(
      review([
        consumer('late-first', {
          initialVisibilityMilliseconds: 5_000,
          renewalIntervalMilliseconds: 6_000,
          workHorizonMilliseconds: 7_000,
        }),
      ]).observations[0],
    ).toMatchObject({
      code: 'configured-coverage-loss',
      successfulRenewals: '0',
      configuredCoverageMilliseconds: '5000',
      newlyLostCoverageMilliseconds: '2000',
    });
  });

  it('handles zero allowance and processing that ends before any renewal', () => {
    expect(
      review([
        consumer('none', { maximumSuccessfulRenewals: 0, workHorizonMilliseconds: 9_000 }),
        consumer('early', { workHorizonMilliseconds: 3_000 }),
      ]).observations.map(({ code, successfulRenewals }) => [code, successfulRenewals]),
    ).toEqual([
      ['within-lease-coverage', '0'],
      ['within-lease-coverage', '0'],
    ]);
  });

  it('requires explicit semantics when a renewal or work horizon ties expiration', () => {
    expect(
      review([
        consumer('renewal-tie', {
          renewalIntervalMilliseconds: 10_000,
          expirationBoundary: 'unknown',
        }),
        consumer('horizon-tie', {
          maximumSuccessfulRenewals: 0,
          workHorizonMilliseconds: 10_000,
          expirationBoundary: 'unknown',
        }),
      ]).observations.map(({ code }) => code),
    ).toEqual(['boundary-unresolved', 'boundary-unresolved']);
    expect(
      review([
        consumer('expiry-wins', {
          renewalIntervalMilliseconds: 10_000,
          workHorizonMilliseconds: 10_000,
          expirationBoundary: 'expired',
        }),
      ]).observations[0],
    ).toMatchObject({
      code: 'configured-coverage-loss',
      successfulRenewals: '0',
      newlyLostCoverageMilliseconds: '0',
    });
  });

  it('counts very large renewal limits with bounded arithmetic', () => {
    expect(
      review([
        consumer('large-count', {
          initialVisibilityMilliseconds: 1,
          renewalIntervalMilliseconds: 1,
          replacementVisibilityMilliseconds: 1,
          maximumSuccessfulRenewals: Number.MAX_SAFE_INTEGER,
          workHorizonMilliseconds: Number.MAX_SAFE_INTEGER,
          expirationBoundary: 'covered',
        }),
      ]).observations[0],
    ).toMatchObject({
      code: 'within-lease-coverage',
      successfulRenewals: String(Number.MAX_SAFE_INTEGER),
      configuredCoverageMilliseconds: String(BigInt(Number.MAX_SAFE_INTEGER) + 1n),
      newlyLostCoverageMilliseconds: '0',
    });
  });

  it('rejects malformed durations, identities and duplicate consumers', () => {
    expect(() => review([consumer('wrong-scope', { scope: 'other' })])).toThrow(/scope/);
    expect(() => review([consumer('wrong-revision', { revision: 'old' })])).toThrow(/revision/);
    expect(() => review([consumer('same'), consumer('same')])).toThrow(/Duplicate/);
    expect(() => review([consumer('bad-interval', { renewalIntervalMilliseconds: 0 })])).toThrow();
    expect(() => review([consumer('unsafe-count', { maximumSuccessfulRenewals: 1.5 })])).toThrow();
    expect(() => review([consumer('bad-boundary', { expirationBoundary: 'maybe' })])).toThrow();
  });
});
