import {
  calculateSnapshotReviewUnitsV1,
  type EntitlementInterval,
  type ReviewQuoteDiffFile,
} from '@ctr/core';
import { describe, expect, it } from 'vitest';

import {
  decideEntitlementAdmission,
  type EntitlementAdmissionInput,
} from '../src/entitlement-admission.js';

const TENANT_ID = 'tenant-parity';
const ENTITLEMENT_KEY = 'review-units';

const interval = (
  value: number,
  effectiveFrom = 0,
  effectiveTo: number | null = null,
  overrides: Partial<Pick<EntitlementInterval<number>, 'tenantId' | 'key'>> = {},
): EntitlementInterval<number> => ({
  tenantId: overrides.tenantId ?? TENANT_ID,
  key: overrides.key ?? ENTITLEMENT_KEY,
  effectiveFrom,
  effectiveTo,
  value,
});

const admissionInput = (
  quote: EntitlementAdmissionInput['quote'],
  overrides: Partial<Omit<EntitlementAdmissionInput, 'quote'>> = {},
): EntitlementAdmissionInput => ({
  tenantId: TENANT_ID,
  key: ENTITLEMENT_KEY,
  at: 99,
  intervals: [interval(30, 0, 100), interval(15, 100, null)],
  quote,
  usedUnits: 10,
  ...overrides,
});

const DELETION_ONLY_FILES: readonly ReviewQuoteDiffFile[] = [
  { additions: 0, deletions: 5 },
  { additions: 0, deletions: 3 },
];

const ADDITION_ONLY_FILES: readonly ReviewQuoteDiffFile[] = [
  { additions: 4, deletions: 0 },
  { additions: 2, deletions: 0 },
];

const MIXED_FILES: readonly ReviewQuoteDiffFile[] = [
  { additions: 7, deletions: 1 },
  { additions: 0, deletions: 2 },
];

describe('quote and offline entitlement admission parity', () => {
  it('agrees on deletion-only, addition-only, mixed and empty captured diffs', () => {
    const cases = [
      {
        name: 'deletion-only',
        files: DELETION_ONLY_FILES,
        factor: 2,
        expected: {
          formulaVersion: 1 as const,
          additions: 0,
          deletions: 8,
          presetDepthFactor: 2,
          reviewUnits: 16,
        },
        limit: 20,
        exactUsed: 4,
      },
      {
        name: 'addition-only',
        files: ADDITION_ONLY_FILES,
        factor: 3,
        expected: {
          formulaVersion: 1 as const,
          additions: 6,
          deletions: 0,
          presetDepthFactor: 3,
          reviewUnits: 18,
        },
        limit: 20,
        exactUsed: 2,
      },
      {
        name: 'mixed',
        files: MIXED_FILES,
        factor: 2,
        expected: {
          formulaVersion: 1 as const,
          additions: 7,
          deletions: 3,
          presetDepthFactor: 2,
          reviewUnits: 20,
        },
        limit: 30,
        exactUsed: 10,
      },
      {
        name: 'empty',
        files: [] as const,
        factor: 2,
        expected: {
          formulaVersion: 1 as const,
          additions: 0,
          deletions: 0,
          presetDepthFactor: 2,
          reviewUnits: 0,
        },
        limit: 10,
        exactUsed: 10,
      },
    ];

    for (const fixture of cases) {
      const quote = calculateSnapshotReviewUnitsV1(fixture.files, fixture.factor);
      expect(quote, fixture.name).toEqual(fixture.expected);
      expect(Object.isFrozen(quote), fixture.name).toBe(true);

      const intervals = [interval(fixture.limit, 0, 100)];
      expect(
        decideEntitlementAdmission(
          admissionInput(quote, { intervals, usedUnits: fixture.exactUsed }),
        ),
        `${fixture.name} exact remaining capacity`,
      ).toEqual({ allowed: true });

      expect(
        decideEntitlementAdmission(
          admissionInput(quote, { intervals, usedUnits: fixture.exactUsed + 1 }),
        ),
        `${fixture.name} one unit short`,
      ).toEqual({ allowed: false, reason: 'insufficient_capacity' });
    }
  });

  it('produces identical quotes and admission decisions for reordered diffs', () => {
    const forwardFiles: readonly ReviewQuoteDiffFile[] = [
      { additions: 4, deletions: 1 },
      { additions: 0, deletions: 3 },
      { additions: 2, deletions: 0 },
    ];
    const reorderedFiles: readonly ReviewQuoteDiffFile[] = [
      { additions: 2, deletions: 0 },
      { additions: 4, deletions: 1 },
      { additions: 0, deletions: 3 },
    ];

    const forwardQuote = calculateSnapshotReviewUnitsV1(forwardFiles, 2);
    const reorderedQuote = calculateSnapshotReviewUnitsV1(reorderedFiles, 2);

    expect(reorderedQuote).toEqual(forwardQuote);
    expect(reorderedQuote.reviewUnits).toBe(20);

    for (const usedUnits of [10, 11]) {
      expect(decideEntitlementAdmission(admissionInput(reorderedQuote, { usedUnits }))).toEqual(
        decideEntitlementAdmission(admissionInput(forwardQuote, { usedUnits })),
      );
    }
  });

  it('respects effective-dated intervals, existing usage and tenant/key isolation', () => {
    const quote = calculateSnapshotReviewUnitsV1(MIXED_FILES, 2);
    expect(quote.reviewUnits).toBe(20);

    // Effective limit is 30 on [0, 100) with 10 used -> 20 remaining (allowed).
    expect(decideEntitlementAdmission(admissionInput(quote, { at: 99, usedUnits: 10 }))).toEqual({
      allowed: true,
    });
    // One unit short before the downgrade.
    expect(decideEntitlementAdmission(admissionInput(quote, { at: 99, usedUnits: 11 }))).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
    // At epoch 100, the downgrade interval [100, null) sets the limit to 15.
    expect(decideEntitlementAdmission(admissionInput(quote, { at: 100, usedUnits: 0 }))).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
    // Before the first effective interval -> missing entitlement.
    expect(decideEntitlementAdmission(admissionInput(quote, { at: -1, usedUnits: 0 }))).toEqual({
      allowed: false,
      reason: 'entitlement_missing',
    });
    // Capacity belonging to another tenant or key does not leak into admission.
    expect(
      decideEntitlementAdmission(
        admissionInput(quote, {
          intervals: [
            interval(100, 0, null, { tenantId: 'other-tenant' }),
            interval(100, 0, null, { key: 'other-key' }),
          ],
          usedUnits: 0,
        }),
      ),
    ).toEqual({ allowed: false, reason: 'entitlement_missing' });
  });

  it('re-evaluates admission accurately when the preset depth factor changes', () => {
    const shallowQuote = calculateSnapshotReviewUnitsV1(MIXED_FILES, 2);
    const deeperQuote = calculateSnapshotReviewUnitsV1(MIXED_FILES, 3);

    expect(shallowQuote.reviewUnits).toBe(20);
    expect(deeperQuote.reviewUnits).toBe(30);

    expect(decideEntitlementAdmission(admissionInput(shallowQuote, { usedUnits: 10 }))).toEqual({
      allowed: true,
    });
    expect(decideEntitlementAdmission(admissionInput(deeperQuote, { usedUnits: 10 }))).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
    // Mixing the updated factor with the stale total from the shallower quote fails closed.
    expect(
      decideEntitlementAdmission(
        admissionInput(
          { ...shallowQuote, presetDepthFactor: deeperQuote.presetDepthFactor },
          { usedUnits: 0 },
        ),
      ),
    ).toEqual({ allowed: false, reason: 'invalid_data' });
  });

  it('rejects stale totals after captured file counts change', () => {
    const mutableFiles: ReviewQuoteDiffFile[] = [
      { additions: 7, deletions: 1 },
      { additions: 0, deletions: 2 },
    ];
    const initialQuote = calculateSnapshotReviewUnitsV1(mutableFiles, 2);
    expect(initialQuote.reviewUnits).toBe(20);
    expect(decideEntitlementAdmission(admissionInput(initialQuote, { usedUnits: 10 }))).toEqual({
      allowed: true,
    });

    // Mutate the caller's file counts after quoting; the frozen quote stays detached.
    mutableFiles[0] = { additions: 8, deletions: 1 };
    expect(initialQuote.additions).toBe(7);
    expect(initialQuote.reviewUnits).toBe(20);

    // Recomputing against the updated files yields 22 units, which exceeds remaining capacity (20).
    const updatedQuote = calculateSnapshotReviewUnitsV1(mutableFiles, 2);
    expect(updatedQuote.reviewUnits).toBe(22);
    const refusedInput = admissionInput(updatedQuote, { usedUnits: 10 });
    const refusedSnapshot = structuredClone(refusedInput);
    expect(decideEntitlementAdmission(refusedInput)).toEqual({
      allowed: false,
      reason: 'insufficient_capacity',
    });
    expect(refusedInput).toEqual(refusedSnapshot);

    // Feeding updated counts with the stale reviewUnits total fails closed.
    expect(
      decideEntitlementAdmission(
        admissionInput(
          {
            ...updatedQuote,
            reviewUnits: initialQuote.reviewUnits,
          },
          { usedUnits: 0 },
        ),
      ),
    ).toEqual({ allowed: false, reason: 'invalid_data' });

    // Feeding stale counts with the updated reviewUnits total also fails closed.
    expect(
      decideEntitlementAdmission(
        admissionInput(
          {
            ...initialQuote,
            reviewUnits: updatedQuote.reviewUnits,
          },
          { usedUnits: 0 },
        ),
      ),
    ).toEqual({ allowed: false, reason: 'invalid_data' });
  });

  it.each([
    {
      label: 'negative additions',
      files: [{ additions: -1, deletions: 0 }],
      factor: 1,
    },
    {
      label: 'negative deletions',
      files: [{ additions: 0, deletions: -1 }],
      factor: 1,
    },
    {
      label: 'negative zero additions',
      files: [{ additions: -0, deletions: 1 }],
      factor: 1,
    },
    {
      label: 'negative zero deletions',
      files: [{ additions: 1, deletions: -0 }],
      factor: 1,
    },
    {
      label: 'fractional count',
      files: [{ additions: 1.5, deletions: 0 }],
      factor: 1,
    },
    {
      label: 'NaN count',
      files: [{ additions: Number.NaN, deletions: 0 }],
      factor: 1,
    },
    {
      label: 'infinite count',
      files: [{ additions: Number.POSITIVE_INFINITY, deletions: 0 }],
      factor: 1,
    },
    {
      label: 'zero depth factor',
      files: MIXED_FILES,
      factor: 0,
    },
    {
      label: 'negative depth factor',
      files: MIXED_FILES,
      factor: -2,
    },
    {
      label: 'fractional depth factor',
      files: MIXED_FILES,
      factor: 1.5,
    },
    {
      label: 'unsafe additions sum across files',
      files: [
        { additions: Number.MAX_SAFE_INTEGER, deletions: 0 },
        { additions: 1, deletions: 0 },
      ],
      factor: 1,
    },
    {
      label: 'unsafe deletions sum across files',
      files: [
        { additions: 0, deletions: Number.MAX_SAFE_INTEGER },
        { additions: 0, deletions: 1 },
      ],
      factor: 1,
    },
    {
      label: 'unsafe combined additions and deletions',
      files: [{ additions: Number.MAX_SAFE_INTEGER, deletions: 1 }],
      factor: 1,
    },
    {
      label: 'unsafe multiplied review units',
      files: [{ additions: Number.MAX_SAFE_INTEGER, deletions: 0 }],
      factor: 2,
    },
  ])('fails before admission on $label', ({ files, factor }) => {
    let admissionCalled = false;

    expect(() => {
      const quote = calculateSnapshotReviewUnitsV1(files, factor);
      admissionCalled = true;
      decideEntitlementAdmission(admissionInput(quote, { usedUnits: 0 }));
    }).toThrow(RangeError);

    expect(admissionCalled).toBe(false);
  });
});
