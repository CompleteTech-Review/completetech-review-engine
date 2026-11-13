import { describe, expect, it, vi } from 'vitest';
import {
  checkConnectorTermsForEnablement,
  type ConnectorTermsConfiguration,
  type ConnectorTermsReview,
  type ConnectorTermsStores,
} from '../src/connector-terms-guard.js';

const NOW = Date.parse('2026-11-12T12:00:00Z');
const scope = { tenantId: 'tenant-a', connectorId: 'connector-a' };
const connector: ConnectorTermsConfiguration = {
  ...scope,
  provider: 'example-provider',
  sourcing: 'subscription',
  termsVersion: 'terms-v1',
  revision: 'config-1',
};
const review: ConnectorTermsReview = {
  ...scope,
  id: 'review-1',
  connectorRevision: connector.revision,
  provider: connector.provider,
  termsVersion: connector.termsVersion,
  decision: 'approved',
  reviewedBy: 'reviewer-1',
  reviewedAt: '2026-11-11T12:00:00Z',
  expiresAt: '2026-11-13T12:00:00Z',
  revision: 'review-revision-1',
};
function stores(
  storedConnector: unknown = connector,
  storedReview: unknown = review,
): ConnectorTermsStores {
  return {
    readConnector: vi.fn().mockResolvedValue(storedConnector),
    readTermsReview: vi.fn().mockResolvedValue(storedReview),
    now: () => NOW,
  };
}

describe('connector terms enablement preflight', () => {
  it('reads trusted configuration and approval rather than caller attestation', async () => {
    const trusted = stores();
    const decision = await checkConnectorTermsForEnablement(scope, trusted);
    expect(trusted.readConnector).toHaveBeenCalledWith(scope);
    expect(trusted.readTermsReview).toHaveBeenCalledWith(connector);
    expect(decision).toEqual({ allowed: true, connector, termsReview: review, checkedAt: NOW });
    expect(Object.isFrozen(decision)).toBe(true);
    if (!decision.allowed) throw new Error('expected allowed decision');
    expect(Object.isFrozen(decision.connector)).toBe(true);
    expect(Object.isFrozen(decision.termsReview)).toBe(true);
    expect(decision.connector).not.toBe(connector);
    expect(decision.termsReview).not.toBe(review);
  });

  it.each([
    null,
    {},
    { ...scope, tenantId: ' ' },
    { ...scope, connectorId: '' },
    { ...scope, sourcing: 'byok' },
    { ...scope, termsReview: review },
    { ...scope, approved: true },
  ])('rejects malformed or attested requests before store access: %j', async (request) => {
    const trusted = stores();
    expect(await checkConnectorTermsForEnablement(request, trusted)).toEqual({
      allowed: false,
      reason: 'invalid_request',
    });
    expect(trusted.readConnector).not.toHaveBeenCalled();
    expect(trusted.readTermsReview).not.toHaveBeenCalled();
  });

  it.each([null, undefined])('requires the connector to exist: %j', async (value) => {
    const trusted = stores();
    trusted.readConnector = vi.fn().mockResolvedValue(value);
    expect(await checkConnectorTermsForEnablement(scope, trusted)).toEqual({
      allowed: false,
      reason: 'connector_not_found',
    });
    expect(trusted.readTermsReview).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { ...connector, tenantId: 'tenant-b' },
    { ...connector, connectorId: 'connector-b' },
    { ...connector, sourcing: 'unknown' },
    { ...connector, termsVersion: '' },
  ])('fails closed on invalid or cross-tenant configuration: %j', async (value) => {
    const trusted = stores(value);
    expect(await checkConnectorTermsForEnablement(scope, trusted)).toEqual({
      allowed: false,
      reason: 'invalid_connector',
    });
    expect(trusted.readTermsReview).not.toHaveBeenCalled();
  });

  it.each([null, undefined])('requires a recorded subscription approval: %j', async (value) => {
    const trusted = stores();
    trusted.readTermsReview = vi.fn().mockResolvedValue(value);
    expect(await checkConnectorTermsForEnablement(scope, trusted)).toEqual({
      allowed: false,
      reason: 'terms_review_required',
    });
  });

  it.each(['tenantId', 'connectorId', 'connectorRevision', 'provider', 'termsVersion'] as const)(
    'binds the approval to the exact %s',
    async (field) => {
      expect(
        await checkConnectorTermsForEnablement(
          scope,
          stores(connector, { ...review, [field]: 'other' }),
        ),
      ).toEqual({ allowed: false, reason: 'terms_scope_mismatch' });
    },
  );

  it.each(['rejected', 'revoked'] as const)('denies %s decisions', async (decision) => {
    expect(
      await checkConnectorTermsForEnablement(scope, stores(connector, { ...review, decision })),
    ).toEqual({ allowed: false, reason: 'terms_not_approved' });
  });

  it.each([
    { ...review, reviewedBy: '' },
    { ...review, id: '' },
    { ...review, revision: '' },
    { ...review, reviewedAt: 'not a date' },
    { ...review, expiresAt: '2026-02-30T00:00:00Z' },
    { ...review, decision: 'pending' },
    { ...review, permits: true },
  ])('rejects malformed records: %j', async (value) => {
    expect(await checkConnectorTermsForEnablement(scope, stores(connector, value))).toEqual({
      allowed: false,
      reason: 'invalid_terms_review',
    });
  });

  it.each([
    { ...review, reviewedAt: '2026-11-12T12:00:00.001Z' },
    { ...review, expiresAt: '2026-11-12T12:00:00Z' },
    { ...review, expiresAt: '2026-11-10T12:00:00Z' },
    { ...review, reviewedAt: review.expiresAt },
  ])('rejects future, expired and empty approval intervals: %j', async (value) => {
    expect(await checkConnectorTermsForEnablement(scope, stores(connector, value))).toEqual({
      allowed: false,
      reason: 'terms_not_current',
    });
  });

  it('accepts the start instant but not the expiry instant, including timezone offsets', async () => {
    const value = { ...review, reviewedAt: '2026-11-12T07:00:00-05:00' };
    expect((await checkConnectorTermsForEnablement(scope, stores(connector, value))).allowed).toBe(
      true,
    );
    value.expiresAt = '2026-11-12T07:00:00-05:00';
    expect(await checkConnectorTermsForEnablement(scope, stores(connector, value))).toEqual({
      allowed: false,
      reason: 'terms_not_current',
    });
  });

  it.each(['managed', 'byok', 'self_hosted'] as const)(
    'does not require subscription evidence for trusted %s classification',
    async (sourcing) => {
      const trusted = stores({ ...connector, sourcing }, null);
      expect(await checkConnectorTermsForEnablement(scope, trusted)).toEqual({
        allowed: true,
        connector: { ...connector, sourcing },
        termsReview: null,
        checkedAt: NOW,
      });
      expect(trusted.readTermsReview).not.toHaveBeenCalled();
    },
  );

  it.each(['readConnector', 'readTermsReview', 'now'] as const)(
    'fails closed and does not expose %s failures',
    async (method) => {
      const trusted = stores();
      trusted[method] = vi.fn(() => {
        throw new Error('sensitive provider credentials');
      });
      expect(await checkConnectorTermsForEnablement(scope, trusted)).toEqual({
        allowed: false,
        reason: 'store_unavailable',
      });
    },
  );

  it.each([NaN, Infinity, -1, NOW + 0.5])('rejects an invalid clock: %j', async (now) => {
    const trusted = stores();
    trusted.now = () => now;
    expect(await checkConnectorTermsForEnablement(scope, trusted)).toEqual({
      allowed: false,
      reason: 'store_unavailable',
    });
  });

  it('contains failures from malformed request and stored-record accessors', async () => {
    const throwing = Object.defineProperty({}, 'tenantId', {
      get() {
        throw new Error('private record material');
      },
      enumerable: true,
    });
    expect(await checkConnectorTermsForEnablement(throwing, stores())).toEqual({
      allowed: false,
      reason: 'invalid_request',
    });
    expect(await checkConnectorTermsForEnablement(scope, stores(throwing))).toEqual({
      allowed: false,
      reason: 'invalid_connector',
    });
    expect(await checkConnectorTermsForEnablement(scope, stores(connector, throwing))).toEqual({
      allowed: false,
      reason: 'invalid_terms_review',
    });
  });

  it('reads the latest review on each attempt, so an old approval does not mask revocation', async () => {
    const trusted = stores();
    trusted.readTermsReview = vi
      .fn()
      .mockResolvedValueOnce(review)
      .mockResolvedValueOnce({ ...review, decision: 'revoked', revision: 'review-revision-2' });
    expect((await checkConnectorTermsForEnablement(scope, trusted)).allowed).toBe(true);
    expect(await checkConnectorTermsForEnablement(scope, trusted)).toEqual({
      allowed: false,
      reason: 'terms_not_approved',
    });
  });
});
