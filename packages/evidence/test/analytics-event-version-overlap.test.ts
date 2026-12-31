import { describe, expect, it } from 'vitest';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import {
  ANALYTICS_EVENT_VERSION_OVERLAP_VERSION,
  compareAnalyticsEventVersionOverlap,
  type ActiveAnalyticsContract,
  type ScopedAnalyticsEventEmission,
} from '../src/analytics-event-version-overlap.js';

const prop = (name: string, type = 'string', required = false) => ({ name, type, required });
const eventDecl = (name: string, properties = [prop('id', 'string', true)]) => ({
  name,
  properties,
});
const schema = (...events: ReturnType<typeof eventDecl>[]): AnalyticsEventInventory => ({
  complete: true,
  events,
});
const contract = (
  version: string,
  inventory: AnalyticsEventInventory,
  scope?: string,
): ActiveAnalyticsContract => ({
  version,
  schema: inventory,
  ...(scope === undefined ? {} : { scope }),
});
const emission = (
  event: string,
  path: string,
  line: number,
  properties: { name: string; type: string }[] = [{ name: 'id', type: 'string' }],
  hasDynamicProperties = false,
  scope?: string,
): ScopedAnalyticsEventEmission => ({
  event,
  path,
  line,
  properties,
  hasDynamicProperties,
  ...(scope === undefined ? {} : { scope }),
});

describe('analytics event version overlap', () => {
  it('allows a safe additive optional field without transition violations', () => {
    const v1 = schema(eventDecl('checkout', [prop('id', 'string', true)]));
    const v2 = schema(
      eventDecl('checkout', [prop('id', 'string', true), prop('coupon', 'string', false)]),
    );
    const result = compareAnalyticsEventVersionOverlap({
      currentVersion: 'v2',
      activeContracts: [contract('v1', v1), contract('v2', v2)],
      emissions: [
        emission('checkout', 'src/checkout.ts', 10, [
          { name: 'id', type: 'string' },
          { name: 'coupon', type: 'string' },
        ]),
        emission('checkout', 'src/quick-buy.ts', 20, [{ name: 'id', type: 'string' }]),
      ],
    });

    expect(result).toEqual({
      validatorVersion: ANALYTICS_EVENT_VERSION_OVERLAP_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      currentVersion: 'v2',
      activeVersions: ['v1', 'v2'],
      violationsByVersionAndFile: [],
    });
  });

  it('reports a removed required property grouped by previous version and file location', () => {
    const v1 = schema(
      eventDecl('checkout', [prop('id', 'string', true), prop('currency', 'string', true)]),
    );
    const v2 = schema(eventDecl('checkout', [prop('id', 'string', true)]));
    const result = compareAnalyticsEventVersionOverlap({
      currentVersion: 'v2',
      activeContracts: [contract('v1', v1), contract('v2', v2)],
      emissions: [
        emission('checkout', 'src/cart.ts', 12, [{ name: 'id', type: 'string' }]),
        emission('checkout', 'src/cart.ts', 34, [{ name: 'id', type: 'string' }]),
        emission('checkout', 'src/legacy.ts', 5, [
          { name: 'id', type: 'string' },
          { name: 'currency', type: 'string' },
        ]),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.violationsByVersionAndFile).toEqual([
      {
        scope: 'default',
        version: 'v1',
        path: 'src/cart.ts',
        missingRequiredProperties: [
          {
            event: 'checkout',
            property: 'currency',
            line: 12,
            evidenceLevel: 'model_inferred',
          },
          {
            event: 'checkout',
            property: 'currency',
            line: 34,
            evidenceLevel: 'model_inferred',
          },
        ],
        typeConflicts: [],
        undeclaredEvents: [],
        inconclusive: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports type conflicts when an emission satisfies current contract but violates a previous version', () => {
    const v1 = schema(
      eventDecl('checkout', [prop('id', 'string', true), prop('amount', 'number', true)]),
    );
    const v2 = schema(
      eventDecl('checkout', [prop('id', 'string', true), prop('amount', 'string', true)]),
    );
    const result = compareAnalyticsEventVersionOverlap({
      currentVersion: 'v2',
      activeContracts: [contract('v1', v1), contract('v2', v2)],
      emissions: [
        emission('checkout', 'src/pay.ts', 44, [
          { name: 'id', type: 'string' },
          { name: 'amount', type: 'string' },
        ]),
        // Already violates v2, so it must not be reported as a current-satisfying overlap violation.
        emission('checkout', 'src/broken.ts', 18, [
          { name: 'id', type: 'string' },
          { name: 'amount', type: 'number' },
        ]),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.violationsByVersionAndFile).toEqual([
      {
        scope: 'default',
        version: 'v1',
        path: 'src/pay.ts',
        missingRequiredProperties: [],
        typeConflicts: [
          {
            event: 'checkout',
            property: 'amount',
            expectedType: 'number',
            actualType: 'string',
            line: 44,
            evidenceLevel: 'model_inferred',
          },
        ],
        undeclaredEvents: [],
        inconclusive: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks dynamic emissions as inconclusive when a previous required property is not statically known', () => {
    const v1 = schema(
      eventDecl('checkout', [prop('id', 'string', true), prop('currency', 'string', true)]),
    );
    const v2 = schema(eventDecl('checkout', [prop('id', 'string', true)]));
    const result = compareAnalyticsEventVersionOverlap({
      currentVersion: 'v2',
      activeContracts: [contract('v1', v1), contract('v2', v2)],
      emissions: [
        emission('checkout', 'src/dynamic.ts', 7, [{ name: 'id', type: 'string' }], true),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.violationsByVersionAndFile).toEqual([
      {
        scope: 'default',
        version: 'v1',
        path: 'src/dynamic.ts',
        missingRequiredProperties: [],
        typeConflicts: [],
        undeclaredEvents: [],
        inconclusive: [
          {
            reason: 'dynamic-properties',
            event: 'checkout',
            property: 'currency',
            line: 7,
            evidenceLevel: 'model_inferred',
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects missing current version, empty versions, duplicate version pairs, and unknown emission scopes', () => {
    const v1 = schema(eventDecl('checkout'));
    const v2 = schema(eventDecl('checkout'));

    expect(() =>
      compareAnalyticsEventVersionOverlap({
        currentVersion: 'v3',
        activeContracts: [contract('v1', v1), contract('v2', v2)],
        emissions: [],
      }),
    ).toThrow('missing current contract version');

    expect(() =>
      compareAnalyticsEventVersionOverlap({
        currentVersion: 'v2',
        activeContracts: [],
        emissions: [],
      }),
    ).toThrow('invalid active contracts');

    expect(() =>
      compareAnalyticsEventVersionOverlap({
        currentVersion: 'v2',
        activeContracts: [contract('v1', v1), contract('v1', v2), contract('v2', v2)],
        emissions: [],
      }),
    ).toThrow('duplicate contract version');

    expect(() =>
      compareAnalyticsEventVersionOverlap({
        currentVersion: 'v2',
        activeContracts: [contract('v2', v2, 'web')],
        emissions: [
          emission('checkout', 'src/app.ts', 1, [{ name: 'id', type: 'string' }], false, 'mobile'),
        ],
      }),
    ).toThrow('missing active contract scope');

    expect(() =>
      compareAnalyticsEventVersionOverlap({
        currentVersion: 'v2',
        activeContracts: [contract('v2', v2, 'web'), contract('v1', v1, 'mobile')],
        emissions: [],
      }),
    ).toThrow('missing current contract version');
  });

  it('isolates colliding event names across scopes and produces deterministic order', () => {
    const webV1 = schema(
      eventDecl('purchase', [prop('id', 'string', true), prop('currency', 'string', true)]),
    );
    const webV2 = schema(eventDecl('purchase', [prop('id', 'string', true)]));
    const mobileV1 = schema(
      eventDecl('purchase', [prop('id', 'string', true), prop('amount', 'number', true)]),
    );
    const mobileV2 = schema(
      eventDecl('purchase', [prop('id', 'string', true), prop('amount', 'string', true)]),
    );

    const activeContracts = [
      contract('v1', webV1, 'web'),
      contract('v2', webV2, 'web'),
      contract('v1', mobileV1, 'mobile'),
      contract('v2', mobileV2, 'mobile'),
    ];
    const emissions = [
      emission('purchase', 'src/shared.ts', 10, [{ name: 'id', type: 'string' }], false, 'web'),
      emission(
        'purchase',
        'src/shared.ts',
        10,
        [
          { name: 'id', type: 'string' },
          { name: 'amount', type: 'string' },
        ],
        false,
        'mobile',
      ),
    ];

    const first = compareAnalyticsEventVersionOverlap({
      currentVersion: 'v2',
      activeContracts,
      emissions,
    });
    const second = compareAnalyticsEventVersionOverlap({
      currentVersion: 'v2',
      activeContracts: [...activeContracts].reverse(),
      emissions: [...emissions].reverse(),
    });

    expect(first).toEqual(second);
    expect(first.violationsByVersionAndFile).toEqual([
      {
        scope: 'mobile',
        version: 'v1',
        path: 'src/shared.ts',
        missingRequiredProperties: [],
        typeConflicts: [
          {
            event: 'purchase',
            property: 'amount',
            expectedType: 'number',
            actualType: 'string',
            line: 10,
            evidenceLevel: 'model_inferred',
          },
        ],
        undeclaredEvents: [],
        inconclusive: [],
        evidenceLevel: 'model_inferred',
      },
      {
        scope: 'web',
        version: 'v1',
        path: 'src/shared.ts',
        missingRequiredProperties: [
          {
            event: 'purchase',
            property: 'currency',
            line: 10,
            evidenceLevel: 'model_inferred',
          },
        ],
        typeConflicts: [],
        undeclaredEvents: [],
        inconclusive: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('caps evidence at model_inferred, rejects oversized contract sets, and drops extra values', () => {
    const inv = schema(eventDecl('checkout', [prop('id', 'string', true)]));
    const oversized = Array.from({ length: 17 }, (_, i) => contract(`v${i}`, inv));
    expect(() =>
      compareAnalyticsEventVersionOverlap({
        currentVersion: 'v0',
        activeContracts: oversized,
        emissions: [],
      }),
    ).toThrow('invalid or oversized input');

    const v1 = schema(
      eventDecl('checkout', [prop('id', 'string', true), prop('currency', 'string', true)]),
    );
    const raw = {
      ...emission('checkout', 'src/a.ts', 3, [{ name: 'id', type: 'string' }]),
      secret: 'do-not-retain',
    };
    const result = compareAnalyticsEventVersionOverlap({
      currentVersion: 'v2',
      activeContracts: [contract('v1', v1), contract('v2', inv)],
      emissions: [raw],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(JSON.stringify(result)).not.toContain('do-not-retain');
  });

  it('propagates incomplete schemas as inconclusive without hiding determinate overlap failures', () => {
    const v1: AnalyticsEventInventory = {
      complete: false,
      events: [
        eventDecl('checkout', [prop('id', 'string', true), prop('currency', 'string', true)]),
      ],
    };
    const v2: AnalyticsEventInventory = {
      complete: true,
      events: [eventDecl('checkout', [prop('id', 'string', true)])],
    };
    const result = compareAnalyticsEventVersionOverlap({
      currentVersion: 'v2',
      activeContracts: [contract('v1', v1), contract('v2', v2)],
      emissions: [emission('checkout', 'src/a.ts', 5, [{ name: 'id', type: 'string' }])],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.violationsByVersionAndFile[0]?.missingRequiredProperties).toEqual([
      {
        event: 'checkout',
        property: 'currency',
        line: 5,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });
});
