import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decidePurchaseConfirmation, proposeEnterpriseGrant } from '@ctr/core';

test('built package entry exposes enterprise grant proposals', () => {
  const { grant, audit } = proposeEnterpriseGrant({
    tenantId: 'tenant-a',
    key: 'reviews',
    billingMode: 'invoice',
    actorId: 'admin-a',
    approvalReference: 'approval-1',
    decision: { allowed: true, tenantId: 'tenant-a', actorId: 'admin-a' },
    limits: { seats: 10 },
    effectiveFrom: 100,
    effectiveTo: 200,
    now: 50,
    existing: [],
  });
  assert.deepEqual(grant.value, { seats: 10 });
  assert.deepEqual(audit.limits, grant.value);
});

test('built package entry also exposes purchase confirmation', () => {
  const result = decidePurchaseConfirmation({
    purchase: { tenant: 'tenant-a', payer: 'payer-a', product: 'reviews', purchase: 'purchase-a' },
    redirect: 'success',
    observations: [],
  });
  assert.equal(result.decision, 'pending');
});
