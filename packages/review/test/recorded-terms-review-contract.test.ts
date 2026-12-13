import {
  checkConnectorTermsForEnablement,
  type ConnectorTermsConfiguration,
  type ConnectorTermsReview,
} from '@ctr/review';
import { describe, expect, it } from 'vitest';

const checkedAt = Date.parse('2026-12-12T09:00:00Z');
const scope = { tenantId: 'fixture-tenant', connectorId: 'fixture-connector' };
const connector: ConnectorTermsConfiguration = {
  ...scope,
  provider: 'fictional-subscription-provider',
  sourcing: 'subscription',
  termsVersion: 'fixture-terms-v1',
  revision: 'fixture-config-v1',
};
const review: ConnectorTermsReview = {
  ...scope,
  id: 'fixture-review',
  connectorRevision: connector.revision,
  provider: connector.provider,
  termsVersion: connector.termsVersion,
  decision: 'approved',
  reviewedBy: 'fixture-reviewer',
  reviewedAt: '2026-12-11T09:00:00Z',
  expiresAt: '2026-12-13T09:00:00Z',
  revision: 'fixture-review-v1',
};

function checkWithReview(storedReview: unknown) {
  return checkConnectorTermsForEnablement(scope, {
    readConnector: () => Promise.resolve(connector),
    readTermsReview: () => Promise.resolve(storedReview),
    now: () => checkedAt,
  });
}

describe('recorded subscription terms review contract', () => {
  it('returns the complete synthetic review and its checked configuration', async () => {
    expect(await checkWithReview(review)).toStrictEqual({
      allowed: true,
      connector,
      termsReview: review,
      checkedAt,
    });
  });

  it.each(Object.keys(review))('denies a stored review missing %s', async (field) => {
    const incompleteReview = Object.fromEntries(
      Object.entries(review).filter(([key]) => key !== field),
    );
    expect(await checkWithReview(incompleteReview)).toStrictEqual({
      allowed: false,
      reason: 'invalid_terms_review',
    });
  });
});
