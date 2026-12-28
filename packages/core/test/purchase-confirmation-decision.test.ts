import { describe, expect, it } from 'vitest';
import {
  decidePurchaseConfirmation,
  type PurchaseObservation,
} from '../src/purchase-confirmation-decision.js';

const purchase = {
  tenant: 'tenant-1',
  payer: 'payer-1',
  product: 'product-1',
  purchase: 'purchase-1',
};
const event: PurchaseObservation = {
  ...purchase,
  id: 'event-1',
  source: 'verified_event',
  status: 'confirmed',
};
const decide = (
  observations: PurchaseObservation[],
  redirect: 'success' | 'cancel' | 'none' = 'success',
) => decidePurchaseConfirmation({ purchase, redirect, observations });

describe('purchase confirmation', () => {
  it('keeps a success redirect without trusted confirmation pending', () => {
    expect(decide([])).toEqual({
      decision: 'pending',
      audit: { reason: 'no_confirmation', observationIds: [] },
    });
  });
  it('allows evaluation for a verified matching event or authoritative confirmation', () => {
    for (const source of ['verified_event', 'authoritative_state'] as const) {
      expect(decide([{ ...event, source }])).toEqual({
        decision: 'evaluate',
        audit: { reason: 'confirmed', observationIds: ['event-1'] },
      });
    }
  });
  it.each(['tenant', 'payer', 'product', 'purchase'] as const)(
    'rejects a mismatched %s even alongside a matching event',
    (field) => {
      expect(decide([event, { ...event, id: 'event-2', [field]: 'different' }]).decision).toBe(
        'reject',
      );
    },
  );
  it('does not treat a browser cancellation as authoritative, and keeps a trusted cancellation from evaluation', () => {
    expect(decide([], 'cancel').decision).toBe('pending');
    expect(decide([{ ...event, status: 'cancelled' }]).decision).toBe('cancelled');
  });
  it('rejects conflicting observations and conflicting reuse of an id', () => {
    expect(decide([event, { ...event, id: 'event-2', status: 'cancelled' }]).audit.reason).toBe(
      'conflicting_observations',
    );
    expect(decide([event, { ...event, source: 'authoritative_state' }]).audit.reason).toBe(
      'conflicting_observations',
    );
  });
  it('deduplicates identical repeated confirmation without side effects', () => {
    const observations = [event, { ...event }];
    const input = structuredClone(observations);
    expect(decide(observations)).toEqual(decide([event]));
    expect(observations).toEqual(input);
    expect(decide(observations)).toEqual(decide(observations));
  });
  it('fails closed for malformed identities and unrecognized trusted observations', () => {
    expect(
      decidePurchaseConfirmation({
        purchase: { ...purchase, tenant: '' },
        redirect: 'none',
        observations: [event],
      }).decision,
    ).toBe('reject');
    expect(
      decide([{ ...event, status: 'unknown' } as unknown as PurchaseObservation]).decision,
    ).toBe('reject');
    expect(
      decide([{ ...event, source: 'browser' } as unknown as PurchaseObservation]).decision,
    ).toBe('reject');
  });
  it('keeps a trusted pending observation pending and rejects conflicting status', () => {
    expect(decide([{ ...event, status: 'pending' }]).decision).toBe('pending');
    expect(decide([event, { ...event, id: 'event-2', status: 'pending' }]).decision).toBe('reject');
  });
});
