import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION,
  compareAnalyticsPropertyUnits,
  type AnalyticsEventUnitDeclaration,
  type AnalyticsNumericPropertyUnitDeclaration,
  type AnalyticsPropertyUnitInventory,
} from '../src/analytics-property-unit-drift.js';

const loc = (path: string, line: number) => ({ path, line });

const prop = (
  name: string,
  type: string,
  unit: string | undefined,
  path: string,
  line: number,
): AnalyticsNumericPropertyUnitDeclaration => ({
  name,
  type,
  ...(unit !== undefined ? { unit } : {}),
  source: loc(path, line),
});

const event = (
  name: string,
  properties: readonly AnalyticsNumericPropertyUnitDeclaration[],
): AnalyticsEventUnitDeclaration => ({
  name,
  properties,
});

const inventory = (
  ...events: readonly AnalyticsEventUnitDeclaration[]
): AnalyticsPropertyUnitInventory => ({
  complete: true,
  events,
});

const compare = (before: unknown, after: unknown) =>
  compareAnalyticsPropertyUnits({
    before: before as AnalyticsPropertyUnitInventory,
    after: after as AnalyticsPropertyUnitInventory,
  });

describe('analytics property unit drift', () => {
  it('detects milliseconds to seconds on a retained numeric property with source locations', () => {
    const result = compare(
      inventory(
        event('checkout_completed', [
          prop('duration', 'number', 'ms', 'schemas/checkout.json', 12),
        ]),
      ),
      inventory(
        event('checkout_completed', [prop('duration', 'number', 's', 'schemas/checkout.json', 14)]),
      ),
    );

    expect(result).toEqual({
      validatorVersion: ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'changed-property-unit',
          event: 'checkout_completed',
          property: 'duration',
          type: 'number',
          beforeUnit: 'ms',
          afterUnit: 's',
          beforeSource: { path: 'schemas/checkout.json', line: 12 },
          afterSource: { path: 'schemas/checkout.json', line: 14 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('detects percent to ratio on a retained numeric property', () => {
    const result = compare(
      inventory(
        event('discount_applied', [prop('rate', 'float64', 'percent', 'schemas/pricing.json', 22)]),
      ),
      inventory(
        event('discount_applied', [prop('rate', 'float64', 'ratio', 'schemas/pricing.json', 25)]),
      ),
    );

    expect(result).toEqual({
      validatorVersion: ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'changed-property-unit',
          event: 'discount_applied',
          property: 'rate',
          type: 'float64',
          beforeUnit: 'percent',
          afterUnit: 'ratio',
          beforeSource: { path: 'schemas/pricing.json', line: 22 },
          afterSource: { path: 'schemas/pricing.json', line: 25 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps same-named properties in different events independent', () => {
    const result = compare(
      inventory(
        event('checkout_completed', [prop('duration', 'number', 'ms', 'schemas/a.json', 10)]),
        event('upload_completed', [prop('duration', 'number', 'ms', 'schemas/b.json', 20)]),
      ),
      inventory(
        event('checkout_completed', [prop('duration', 'number', 's', 'schemas/a.json', 11)]),
        event('upload_completed', [prop('duration', 'number', 'ms', 'schemas/b.json', 21)]),
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-property-unit',
        event: 'checkout_completed',
        property: 'duration',
        type: 'number',
        beforeUnit: 'ms',
        afterUnit: 's',
        beforeSource: { path: 'schemas/a.json', line: 10 },
        afterSource: { path: 'schemas/a.json', line: 11 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats a changed event name as a removed event rather than a unit drift', () => {
    const result = compare(
      inventory(
        event('checkout_started', [prop('duration', 'number', 'ms', 'schemas/old.json', 5)]),
      ),
      inventory(
        event('purchase_started', [prop('duration', 'number', 's', 'schemas/new.json', 5)]),
      ),
    );

    expect(result).toEqual({
      validatorVersion: ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'removed-event',
          event: 'checkout_started',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('distinguishes removed declarations from unknown unit observations without guessing suffixes', () => {
    const result = compare(
      inventory(
        event('page_loaded', [
          prop('duration_ms', 'number', 'ms', 'schemas/page.json', 10),
          prop('discount_pct', 'number', 'percent', 'schemas/page.json', 11),
          prop('removed_latency_ms', 'number', 'ms', 'schemas/page.json', 12),
        ]),
      ),
      inventory(
        event('page_loaded', [
          prop('duration_ms', 'number', undefined, 'schemas/page.json', 10),
          prop('discount_pct', 'number', 'ratio', 'schemas/page.json', 11),
        ]),
      ),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-property-unit',
        event: 'page_loaded',
        property: 'discount_pct',
        type: 'number',
        beforeUnit: 'percent',
        afterUnit: 'ratio',
        beforeSource: { path: 'schemas/page.json', line: 11 },
        afterSource: { path: 'schemas/page.json', line: 11 },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-property',
        event: 'page_loaded',
        property: 'removed_latency_ms',
        beforeSource: { path: 'schemas/page.json', line: 12 },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unknown-unit',
        event: 'page_loaded',
        property: 'duration_ms',
        type: 'number',
        beforeUnit: 'ms',
        beforeSource: { path: 'schemas/page.json', line: 10 },
        afterSource: { path: 'schemas/page.json', line: 10 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('skips non-numeric properties and properties whose declared type changed', () => {
    const result = compare(
      inventory(
        event('checkout_completed', [
          prop('currency', 'string', 'usd', 'schemas/c.json', 1),
          prop('duration', 'number', 'ms', 'schemas/c.json', 2),
        ]),
      ),
      inventory(
        event('checkout_completed', [
          prop('currency', 'string', 'eur', 'schemas/c.json', 1),
          prop('duration', 'string', 's', 'schemas/c.json', 2),
        ]),
      ),
    );

    expect(result).toEqual({
      validatorVersion: ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('returns inconclusive for incomplete inventories while still validating malformed inputs', () => {
    const complete = inventory(
      event('checkout_completed', [prop('duration', 'number', 'ms', 'schemas/a.json', 1)]),
    );
    const incomplete = {
      complete: false,
      events: [event('checkout_completed', [prop('duration', 'number', 's', 'schemas/a.json', 1)])],
    };

    expect(compare(complete, incomplete)).toEqual({
      validatorVersion: ANALYTICS_PROPERTY_UNIT_DRIFT_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-inventory',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(compare(incomplete, complete).status).toBe('inconclusive');

    expect(() =>
      compare(complete, {
        complete: false,
        events: [
          event('checkout_completed', [prop('bad name', 'number', 'ms', 'schemas/a.json', 1)]),
        ],
      }),
    ).toThrow('invalid property declaration');
  });

  it('rejects duplicate event and property declarations', () => {
    const valid = inventory(
      event('checkout_completed', [prop('duration', 'number', 'ms', 'schemas/a.json', 1)]),
    );

    expect(() =>
      compare(
        valid,
        inventory(
          event('checkout_completed', [prop('duration', 'number', 'ms', 'schemas/a.json', 1)]),
          event('checkout_completed', [prop('other', 'number', 's', 'schemas/a.json', 2)]),
        ),
      ),
    ).toThrow('duplicate event declaration');

    expect(() =>
      compare(
        valid,
        inventory(
          event('checkout_completed', [
            prop('duration', 'number', 'ms', 'schemas/a.json', 1),
            prop('duration', 'number', 's', 'schemas/a.json', 2),
          ]),
        ),
      ),
    ).toThrow('duplicate property declaration');
  });

  it('rejects invalid units, unsafe paths, invalid lines, and oversized inventories', () => {
    const valid = inventory(
      event('checkout_completed', [prop('duration', 'number', 'ms', 'schemas/a.json', 1)]),
    );

    expect(() =>
      compare(
        valid,
        inventory(
          event('checkout_completed', [
            prop('duration', 'number', 'ms;payload', 'schemas/a.json', 1),
          ]),
        ),
      ),
    ).toThrow('invalid property unit');

    for (const badPath of ['/abs/a.json', '../escape.json', 'win\\path.json', 'C:/a.json', '']) {
      expect(() =>
        compare(
          valid,
          inventory(event('checkout_completed', [prop('duration', 'number', 'ms', badPath, 1)])),
        ),
      ).toThrow('invalid source path');
    }

    expect(() =>
      compare(
        valid,
        inventory(
          event('checkout_completed', [prop('duration', 'number', 'ms', 'schemas/a.json', 0)]),
        ),
      ),
    ).toThrow('invalid source line');

    expect(() =>
      compare(valid, inventory(...Array.from({ length: 1001 }, (_, i) => event(`event_${i}`, [])))),
    ).toThrow('invalid or oversized input');

    expect(() =>
      compare(
        valid,
        inventory(
          event(
            'checkout_completed',
            Array.from({ length: 10001 }, (_, i) =>
              prop(`p_${i}`, 'number', 'ms', 'schemas/a.json', 1),
            ),
          ),
        ),
      ),
    ).toThrow('invalid or oversized input');
  });

  it('is deterministic under permutation, does not mutate inputs, and drops samples/customer data', () => {
    const before = {
      complete: true,
      events: [
        {
          name: 'z_event',
          sample: { customerId: 'cust_secret_1', amount: 4200 },
          properties: [
            { ...prop('duration', 'number', 'ms', 'schemas/z.json', 2), sample: 1500 },
            { ...prop('rate', 'number', 'percent', 'schemas/z.json', 3), value: 15 },
          ],
        },
        {
          name: 'a_event',
          properties: [prop('latency', 'integer', 'ms', 'schemas/a.json', 4)],
        },
      ],
    };
    const after = {
      complete: true,
      events: [
        {
          name: 'a_event',
          properties: [prop('latency', 'integer', 's', 'schemas/a.json', 4)],
        },
        {
          name: 'z_event',
          properties: [
            prop('rate', 'number', 'ratio', 'schemas/z.json', 3),
            prop('duration', 'number', 's', 'schemas/z.json', 2),
          ],
        },
      ],
    };

    const snapshot = structuredClone({ before, after });
    const first = compare(before, after);
    const second = compare(
      { complete: true, events: [...before.events].reverse() },
      { complete: true, events: [...after.events].reverse() },
    );

    expect(first).toEqual(second);
    expect({ before, after }).toEqual(snapshot);
    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain('cust_secret_1');
    expect(serialized).not.toContain('1500');
    expect(serialized).not.toContain('4200');
    expect(first.evidenceLevel).toBe('model_inferred');
  });
});
