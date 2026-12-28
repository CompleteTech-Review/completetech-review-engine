import { describe, expect, it } from 'vitest';

import {
  proposeEnterpriseGrant,
  type EnterpriseGrantProposal,
  type EnterpriseGrantRequest,
} from '../src/index.js';
import { selectEntitlementAt } from '../src/entitlement-interval.js';

const request = (): EnterpriseGrantRequest => ({
  tenantId: 'tenant-a',
  key: 'reviews',
  billingMode: 'invoice',
  actorId: 'admin-a',
  approvalReference: 'approval-1',
  decision: { allowed: true, tenantId: 'tenant-a', actorId: 'admin-a' },
  limits: { reviewUnits: 100, seats: 0 },
  effectiveFrom: 100,
  effectiveTo: 200,
  now: 50,
  existing: [],
});

describe('enterprise grant proposal', () => {
  it('returns matching grant and audit proposals compatible with the selector', () => {
    const input = request();
    const before = structuredClone(input);
    const result: EnterpriseGrantProposal = proposeEnterpriseGrant(input);
    expect(input).toEqual(before);
    expect(result.grant).toEqual({
      tenantId: 'tenant-a',
      key: 'reviews',
      effectiveFrom: 100,
      effectiveTo: 200,
      value: { reviewUnits: 100, seats: 0 },
    });
    expect(result.audit).toEqual({
      action: 'enterprise_grant_proposed',
      tenantId: 'tenant-a',
      key: 'reviews',
      actorId: 'admin-a',
      approvalReference: 'approval-1',
      effectiveFrom: 100,
      effectiveTo: 200,
      limits: { reviewUnits: 100, seats: 0 },
    });
    expect(selectEntitlementAt([result.grant], 'tenant-a', 'reviews', 99)).toBeUndefined();
    expect(selectEntitlementAt([result.grant], 'tenant-a', 'reviews', 100)).toEqual(result.grant);
    expect(selectEntitlementAt([result.grant], 'tenant-a', 'reviews', 200)).toBeUndefined();
    input.limits.reviewUnits = 999;
    expect(result.grant.value.reviewUnits).toBe(100);
    expect(result.audit.limits.reviewUnits).toBe(100);
  });

  it('rejects denied, mismatched, missing and non-invoice authority without modifying input', () => {
    for (const change of [
      { decision: { allowed: false, tenantId: 'tenant-a', actorId: 'admin-a' } },
      { decision: { allowed: true, tenantId: 'tenant-b', actorId: 'admin-a' } },
      { decision: { allowed: true, tenantId: 'tenant-a', actorId: 'other' } },
      { actorId: ' ' },
      { approvalReference: '' },
      { tenantId: '' },
      { key: ' ' },
      { billingMode: 'disabled' },
      { billingMode: 'marketplace' },
      { billingMode: 'stripe' },
      { billingMode: 'enterprise_invoice' },
    ]) {
      const input = { ...request(), ...change } as EnterpriseGrantRequest;
      const before = structuredClone(input);
      expect(() => proposeEnterpriseGrant(input)).toThrow();
      expect(input).toEqual(before);
    }
  });

  it('rejects invalid limits and intervals including expired grants', () => {
    for (const limits of [
      {},
      { x: -1 },
      { x: 0.5 },
      { x: NaN },
      { x: Infinity },
      { x: Number.MAX_SAFE_INTEGER + 1 },
      { ' ': 1 },
    ]) {
      expect(() => proposeEnterpriseGrant({ ...request(), limits })).toThrow();
    }
    for (const times of [
      { effectiveFrom: 100, effectiveTo: 100 },
      { effectiveFrom: 201, effectiveTo: 200 },
      { effectiveFrom: NaN },
      { effectiveTo: Infinity },
      { now: 200 },
      { now: 201 },
      { now: 0.5 },
    ])
      expect(() => proposeEnterpriseGrant({ ...request(), ...times })).toThrow();
  });

  it('rejects overlapping scoped intervals and accepts adjacent or unrelated intervals', () => {
    const base = { tenantId: 'tenant-a', key: 'reviews', value: {} };
    for (const [effectiveFrom, effectiveTo] of [
      [0, 101],
      [199, 300],
      [110, 120],
      [0, null],
    ] as const) {
      expect(() =>
        proposeEnterpriseGrant({
          ...request(),
          existing: [{ ...base, effectiveFrom, effectiveTo }],
        }),
      ).toThrow();
    }
    const existing = [
      { ...base, effectiveFrom: 0, effectiveTo: 100 },
      { ...base, effectiveFrom: 200, effectiveTo: null },
      { ...base, tenantId: 'tenant-b', effectiveFrom: 100, effectiveTo: 200 },
      { ...base, key: 'other', effectiveFrom: 100, effectiveTo: 200 },
    ];
    const { grant } = proposeEnterpriseGrant({ ...request(), existing });
    expect(selectEntitlementAt([...existing, grant], 'tenant-a', 'reviews', 100)).toEqual(grant);
    expect(selectEntitlementAt([...existing, grant], 'tenant-a', 'reviews', 200)).toEqual(
      existing[1],
    );
    expect(() =>
      proposeEnterpriseGrant({
        ...request(),
        existing: [{ ...base, effectiveFrom: 2, effectiveTo: 2 }],
      }),
    ).toThrow();
  });
});
