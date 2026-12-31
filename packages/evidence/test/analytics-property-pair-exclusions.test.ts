import { describe, expect, it } from 'vitest';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import {
  ANALYTICS_PROPERTY_PAIR_EXCLUSIONS_VERSION,
  checkAnalyticsPropertyPairExclusions,
  type AnalyticsPropertyExclusionPair,
  type AnalyticsPropertyVariantEmission,
} from '../src/analytics-property-pair-exclusions.js';

const baseSchema: AnalyticsEventInventory = {
  complete: true,
  events: [
    {
      name: 'checkout_completed',
      properties: [
        { name: 'coupon_code', type: 'string', required: false },
        { name: 'gift_card_id', type: 'string', required: false },
        { name: 'guest_email', type: 'string', required: false },
        { name: 'user_id', type: 'string', required: false },
        { name: 'currency', type: 'string', required: true },
        { name: 'amount', type: 'number', required: true },
      ],
    },
    {
      name: 'refund_issued',
      properties: [
        { name: 'guest_email', type: 'string', required: false },
        { name: 'user_id', type: 'string', required: false },
      ],
    },
  ],
};

const pair = (event: string, first: string, second: string): AnalyticsPropertyExclusionPair => ({
  event,
  properties: [first, second],
});

const variant = (
  event: string,
  path: string,
  line: number,
  name: string,
  properties: string[],
  hasDynamicProperties?: boolean,
): AnalyticsPropertyVariantEmission => ({
  event,
  path,
  line,
  variant: name,
  properties,
  ...(hasDynamicProperties !== undefined ? { hasDynamicProperties } : {}),
});

describe('analytics property pair exclusions', () => {
  it('reports a violation with canonical property order when both properties appear in one variant', () => {
    const result = checkAnalyticsPropertyPairExclusions({
      schema: baseSchema,
      exclusions: [pair('checkout_completed', 'user_id', 'guest_email')],
      emissions: [
        variant('checkout_completed', 'src/checkout.ts', 42, 'combined', [
          'user_id',
          'currency',
          'guest_email',
        ]),
      ],
      complete: true,
    });

    expect(result).toEqual({
      validatorVersion: ANALYTICS_PROPERTY_PAIR_EXCLUSIONS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      violations: [
        {
          event: 'checkout_completed',
          properties: ['guest_email', 'user_id'],
          path: 'src/checkout.ts',
          line: 42,
          variant: 'combined',
          evidenceLevel: 'model_inferred',
        },
      ],
      diagnostics: [],
    });
  });

  it('allows alternative branches at the same call-site location without reporting a violation', () => {
    const result = checkAnalyticsPropertyPairExclusions({
      schema: baseSchema,
      exclusions: [pair('checkout_completed', 'guest_email', 'user_id')],
      emissions: [
        variant('checkout_completed', 'src/checkout.ts', 42, 'signed_in', ['user_id', 'currency']),
        variant('checkout_completed', 'src/checkout.ts', 42, 'guest', ['guest_email', 'currency']),
      ],
      complete: true,
    });

    expect(result).toEqual({
      validatorVersion: ANALYTICS_PROPERTY_PAIR_EXCLUSIONS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      violations: [],
      diagnostics: [],
    });
  });

  it('keeps exclusions scoped to their event name when separate events share property names', () => {
    const result = checkAnalyticsPropertyPairExclusions({
      schema: baseSchema,
      exclusions: [pair('checkout_completed', 'guest_email', 'user_id')],
      emissions: [
        variant('checkout_completed', 'src/checkout.ts', 12, 'signed_in', ['user_id']),
        variant('refund_issued', 'src/refund.ts', 18, 'manual', ['guest_email', 'user_id']),
      ],
      complete: true,
    });

    expect(result).toEqual({
      validatorVersion: ANALYTICS_PROPERTY_PAIR_EXCLUSIONS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      violations: [],
      diagnostics: [],
    });
  });

  it('rejects self-referential, reversed duplicate, and contradictory exclusion declarations', () => {
    expect(() =>
      checkAnalyticsPropertyPairExclusions({
        schema: baseSchema,
        exclusions: [pair('checkout_completed', 'user_id', 'user_id')],
        emissions: [],
        complete: true,
      }),
    ).toThrow('self-referential exclusion pair');

    expect(() =>
      checkAnalyticsPropertyPairExclusions({
        schema: baseSchema,
        exclusions: [
          pair('checkout_completed', 'guest_email', 'user_id'),
          pair('checkout_completed', 'user_id', 'guest_email'),
        ],
        emissions: [],
        complete: true,
      }),
    ).toThrow('duplicate exclusion pair');

    expect(() =>
      checkAnalyticsPropertyPairExclusions({
        schema: baseSchema,
        exclusions: [pair('checkout_completed', 'currency', 'amount')],
        emissions: [],
        complete: true,
      }),
    ).toThrow('contradictory exclusion pair');
  });

  it('reports missing schema entries for both exclusions and emissions and marks output inconclusive', () => {
    const result = checkAnalyticsPropertyPairExclusions({
      schema: baseSchema,
      exclusions: [
        pair('missing_event', 'a', 'b'),
        pair('checkout_completed', 'unknown_prop', 'user_id'),
      ],
      emissions: [
        variant('missing_event', 'src/other.ts', 5, 'default', ['a', 'b']),
        variant('checkout_completed', 'src/checkout.ts', 9, 'default', ['user_id', 'extra_prop']),
      ],
      complete: true,
    });

    expect(result.status).toBe('inconclusive');
    expect(result.violations).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'undeclared-event',
        scope: 'emission',
        event: 'missing_event',
        path: 'src/other.ts',
        line: 5,
        variant: 'default',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'undeclared-event',
        scope: 'exclusion',
        event: 'missing_event',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'undeclared-property',
        scope: 'emission',
        event: 'checkout_completed',
        property: 'extra_prop',
        path: 'src/checkout.ts',
        line: 9,
        variant: 'default',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'undeclared-property',
        scope: 'exclusion',
        event: 'checkout_completed',
        property: 'unknown_prop',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes incomplete schema, partial inventories, and dynamic properties from clean results', () => {
    const incompleteInventory = checkAnalyticsPropertyPairExclusions({
      schema: baseSchema,
      exclusions: [],
      emissions: [],
      complete: false,
    });
    expect(incompleteInventory.status).toBe('inconclusive');
    expect(incompleteInventory.diagnostics).toEqual([
      { code: 'incomplete-inventory', evidenceLevel: 'model_inferred' },
    ]);

    const incompleteSchema = checkAnalyticsPropertyPairExclusions({
      schema: { ...baseSchema, complete: false },
      exclusions: [],
      emissions: [],
      complete: true,
    });
    expect(incompleteSchema.status).toBe('inconclusive');
    expect(incompleteSchema.diagnostics).toEqual([
      { code: 'incomplete-schema', evidenceLevel: 'model_inferred' },
    ]);

    const dynamicEmission = checkAnalyticsPropertyPairExclusions({
      schema: baseSchema,
      exclusions: [pair('checkout_completed', 'guest_email', 'user_id')],
      emissions: [
        variant('checkout_completed', 'src/checkout.ts', 42, 'spread', ['user_id'], true),
      ],
      complete: true,
    });
    expect(dynamicEmission.status).toBe('inconclusive');
    expect(dynamicEmission.violations).toEqual([]);
    expect(dynamicEmission.diagnostics).toEqual([
      {
        code: 'dynamic-properties',
        event: 'checkout_completed',
        path: 'src/checkout.ts',
        line: 42,
        variant: 'spread',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('produces identical output regardless of input ordering and does not mutate inputs', () => {
    const inputA = {
      schema: {
        complete: true,
        events: [
          {
            name: 'checkout_completed',
            properties: [
              { name: 'user_id', type: 'string', required: false },
              { name: 'guest_email', type: 'string', required: false },
              { name: 'gift_card_id', type: 'string', required: false },
              { name: 'coupon_code', type: 'string', required: false },
            ],
          },
        ],
      },
      exclusions: [
        pair('checkout_completed', 'user_id', 'guest_email'),
        pair('checkout_completed', 'gift_card_id', 'coupon_code'),
      ],
      emissions: [
        variant('checkout_completed', 'src/b.ts', 20, 'v2', ['user_id', 'guest_email']),
        variant('checkout_completed', 'src/a.ts', 10, 'v1', ['gift_card_id', 'coupon_code']),
      ],
      complete: true,
    };

    const inputB = {
      schema: {
        complete: true,
        events: [
          {
            name: 'checkout_completed',
            properties: [...inputA.schema.events[0]!.properties].reverse(),
          },
        ],
      },
      exclusions: [
        pair('checkout_completed', 'coupon_code', 'gift_card_id'),
        pair('checkout_completed', 'guest_email', 'user_id'),
      ],
      emissions: [
        variant('checkout_completed', 'src/a.ts', 10, 'v1', ['coupon_code', 'gift_card_id']),
        variant('checkout_completed', 'src/b.ts', 20, 'v2', ['guest_email', 'user_id']),
      ],
      complete: true,
    };

    const snapshot = structuredClone(inputA);
    const resultA = checkAnalyticsPropertyPairExclusions(inputA);
    const resultB = checkAnalyticsPropertyPairExclusions(inputB);

    expect(resultA).toEqual(resultB);
    expect(inputA).toEqual(snapshot);
  });

  it('rejects duplicate emission variants, malformed paths, and invalid line numbers', () => {
    expect(() =>
      checkAnalyticsPropertyPairExclusions({
        schema: baseSchema,
        exclusions: [],
        emissions: [
          variant('checkout_completed', 'src/a.ts', 10, 'same', ['user_id']),
          variant('checkout_completed', 'src/a.ts', 10, 'same', ['guest_email']),
        ],
        complete: true,
      }),
    ).toThrow('duplicate event emission variant');

    expect(() =>
      checkAnalyticsPropertyPairExclusions({
        schema: baseSchema,
        exclusions: [],
        emissions: [variant('checkout_completed', '/abs/path.ts', 10, 'v1', ['user_id'])],
        complete: true,
      }),
    ).toThrow('invalid call-site path');

    expect(() =>
      checkAnalyticsPropertyPairExclusions({
        schema: baseSchema,
        exclusions: [],
        emissions: [variant('checkout_completed', 'src/a.ts', 0, 'v1', ['user_id'])],
        complete: true,
      }),
    ).toThrow('invalid call-site line');
  });
});
