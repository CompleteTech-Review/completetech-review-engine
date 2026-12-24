import { describe, expect, it, vi } from 'vitest';
import {
  enableSubscriptionConnector,
  type SubscriptionOperatorStore,
} from '../src/subscription-operator.js';

const connector = {
  tenantId: 'tenant',
  connectorId: 'connector',
  provider: 'synthetic',
  sourcing: 'subscription',
  termsVersion: 'v1',
  revision: '1',
};
const review = {
  tenantId: 'tenant',
  connectorId: 'connector',
  id: 'review',
  connectorRevision: '1',
  provider: 'synthetic',
  termsVersion: 'v1',
  decision: 'approved',
  reviewedBy: 'fixture',
  reviewedAt: '2020-01-01T00:00:00.000Z',
  expiresAt: '2099-01-01T00:00:00.000Z',
  revision: '1',
};
function store(): SubscriptionOperatorStore {
  return {
    readConnector: vi.fn(async () => connector),
    readTermsReview: vi.fn(async () => review),
    enable: vi.fn(async () => true),
    readEffective: vi.fn(async () => true),
  };
}

describe('subscription operator', () => {
  it('passes the guard revisions to the atomic writer and verifies readback', async () => {
    const db = store();
    const { signal } = new AbortController();
    await expect(
      enableSubscriptionConnector(
        db,
        'tenant',
        {
          connectorId: 'connector',
          idempotencyKey: 'retry-1',
        },
        signal,
      ),
    ).resolves.toEqual({ enabled: true });
    expect(db.readConnector).toHaveBeenCalledWith('tenant', 'connector', signal);
    expect(db.readTermsReview).toHaveBeenCalledWith('tenant', 'connector', signal);
    expect(db.enable).toHaveBeenCalledWith('tenant', 'connector', '1', '1', 'retry-1', signal);
    expect(db.readEffective).toHaveBeenCalledWith('tenant', 'connector', signal);
  });
  it('stops before activation when cancelled during review', async () => {
    const db = store();
    const controller = new AbortController();
    db.readTermsReview = vi.fn(async () => {
      controller.abort();
      return review;
    });
    await expect(
      enableSubscriptionConnector(
        db,
        'tenant',
        { connectorId: 'connector', idempotencyKey: 'cancel' },
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(db.enable).not.toHaveBeenCalled();
    expect(db.readEffective).not.toHaveBeenCalled();
  });
  it('fails without writing when review is missing or inputs claim evidence', async () => {
    const db = store();
    db.readTermsReview = vi.fn(async () => null);
    await expect(
      enableSubscriptionConnector(db, 'tenant', {
        connectorId: 'connector',
        idempotencyKey: 'retry-1',
      }),
    ).rejects.toThrow();
    await expect(
      enableSubscriptionConnector(db, 'tenant', {
        connectorId: 'connector',
        idempotencyKey: 'retry-1',
        review,
      }),
    ).rejects.toThrow();
    expect(db.enable).not.toHaveBeenCalled();
  });
  it('does not report success when the atomic writer rejects stale evidence or readback fails', async () => {
    const db = store();
    db.enable = vi.fn(async () => {
      throw new Error('stale');
    });
    await expect(
      enableSubscriptionConnector(db, 'tenant', {
        connectorId: 'connector',
        idempotencyKey: 'retry-1',
      }),
    ).rejects.toThrow();
    expect(db.readEffective).not.toHaveBeenCalled();
    db.enable = vi.fn(async () => true);
    db.readEffective = vi.fn(async () => false);
    await expect(
      enableSubscriptionConnector(db, 'tenant', {
        connectorId: 'connector',
        idempotencyKey: 'retry-1',
      }),
    ).rejects.toThrow();
  });
});
