import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHANGED_AREAS,
  scoreDiffRisk,
  decidePurchaseConfirmation,
  assessSubscriptionOwnership,
} from '@ctr/core';

test('built package entry exposes the replayable offline scorer', () => {
  const rubric = {
    method: 'weighted-sum-v1',
    version: 'example-1',
    areaWeights: CHANGED_AREAS.map((area) => ({
      area,
      weight: area === 'documentation' ? 3 : 0,
    })),
    perChangedLine: 2,
    sensitivityWeights: [{ key: 'ordinary', weight: 1 }],
  };
  const record = scoreDiffRisk(
    { paths: ['notes/guide.md'], changedLines: 4, sensitivity: 'ordinary' },
    rubric,
  );
  assert.equal(record.score, 12);
  assert.deepEqual(scoreDiffRisk(record.inputs, record.rubric), record);
});

test('built package entry exposes purchase confirmation decisions', () => {
  const purchase = { tenant: 'tenant', payer: 'payer', product: 'product', purchase: 'purchase' };
  assert.deepEqual(
    decidePurchaseConfirmation({
      purchase,
      redirect: 'success',
      observations: [{ ...purchase, id: 'event', source: 'verified_event', status: 'confirmed' }],
    }),
    { decision: 'evaluate', audit: { reason: 'confirmed', observationIds: ['event'] } },
  );
});

test('built package entry exposes the subscription ownership assessment', () => {
  const claim = {
    channel: 'stripe',
    subscriptionId: 'sub-1',
    payerId: 'payer-1',
    accountId: 'account-1',
    tenantId: 'tenant-1',
  };
  assert.deepEqual(assessSubscriptionOwnership({ scope: claim, claims: [claim], complete: true }), {
    status: 'unambiguous',
    reconcile: false,
  });
});
