import { describe, expect, it } from 'vitest';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import {
  compareAnalyticsRequiredPropertyAdditions,
  type AnalyticsRequiredPropertyEmission,
} from '../src/analytics-required-property-additions.js';

const prop = (name: string, required = false) => ({ name, type: 'string', required });
const schema = (required: boolean): AnalyticsEventInventory => ({
  complete: true,
  events: [{ name: 'checkout', properties: [prop('id', true), prop('campaign', required)] }],
});
const emission = (
  siteId: string,
  line: number,
  properties: { name: string; type: string }[] = [{ name: 'id', type: 'string' }],
  hasDynamicProperties = false,
): AnalyticsRequiredPropertyEmission => ({
  siteId,
  event: 'checkout',
  path: 'src/checkout.ts',
  line,
  properties,
  hasDynamicProperties,
});
const compare = (
  before: AnalyticsEventInventory,
  after: AnalyticsEventInventory,
  beforeEmissions: AnalyticsRequiredPropertyEmission[],
  afterEmissions: AnalyticsRequiredPropertyEmission[],
) => compareAnalyticsRequiredPropertyAdditions({ before, after, beforeEmissions, afterEmissions });

describe('analytics required property additions', () => {
  it('separates a new obligation from a confirmed omission at a previously valid site', () => {
    const result = compare(
      schema(false),
      schema(true),
      [emission('main', 10)],
      [emission('main', 14)],
    );
    expect(
      result.newObligations.map(({ diagnostic }) => [
        diagnostic.event,
        'property' in diagnostic ? diagnostic.property : undefined,
      ]),
    ).toEqual([['checkout', 'campaign']]);
    expect(
      result.newlyProvenOmissions.map(({ diagnostic }) => [
        diagnostic.event,
        'property' in diagnostic ? diagnostic.property : undefined,
      ]),
    ).toEqual([['checkout', 'campaign']]);
    expect(result.newlyProvenOmissions[0]?.diagnostic).toMatchObject({
      path: 'src/checkout.ts',
      line: 14,
    });
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('accepts unchanged callers, coordinated updates and moved lines by stable site identity', () => {
    const result = compare(
      schema(false),
      schema(true),
      [emission('unchanged', 10), emission('updated', 20)],
      [
        emission('unchanged', 11),
        emission('updated', 21, [
          { name: 'id', type: 'string' },
          { name: 'campaign', type: 'string' },
        ]),
      ],
    );
    expect(result.newObligations.map(({ diagnostic }) => diagnostic.path)).toEqual([
      'src/checkout.ts',
      'src/checkout.ts',
    ]);
    expect(result.newlyProvenOmissions.map(({ diagnostic }) => diagnostic.line)).toEqual([11]);
    expect(result.persistentFailures).toEqual([]);
  });

  it('keeps dynamic spreads inconclusive and attributes findings to event, property and location', () => {
    const result = compare(
      schema(false),
      schema(true),
      [emission('dynamic', 10, [{ name: 'id', type: 'string' }], true)],
      [emission('dynamic', 11, [{ name: 'id', type: 'string' }], true)],
    );
    expect(result.newlyProvenOmissions[0]?.diagnostic).toMatchObject({
      code: 'inconclusive',
      reason: 'dynamic-properties',
      event: 'checkout',
      property: 'campaign',
      path: 'src/checkout.ts',
      line: 11,
      evidenceLevel: 'model_inferred',
    });
    expect(result.status).toBe('inconclusive');
  });

  it('does not infer regressions from a previously invalid site or similarly named properties on other events', () => {
    const before = {
      complete: true,
      events: [
        { name: 'checkout', properties: [prop('id', true), prop('campaign', false)] },
        { name: 'signup', properties: [prop('id', true), prop('campaign', false)] },
      ],
    } satisfies AnalyticsEventInventory;
    const after = {
      complete: true,
      events: [
        { name: 'checkout', properties: [prop('id', true), prop('campaign', true)] },
        { name: 'signup', properties: [prop('id', true), prop('campaign', false)] },
      ],
    } satisfies AnalyticsEventInventory;
    const invalid = { ...emission('bad', 2, [{ name: 'id', type: 'number' }]) };
    const other = { ...emission('other', 3), event: 'signup' };
    const result = compare(before, after, [invalid, other], [invalid, other]);
    expect(result.newlyProvenOmissions).toEqual([]);
    expect(result.newObligations).toHaveLength(1);
  });

  it('rejects malformed, duplicate and incomplete site inventories deterministically', () => {
    const old = [emission('a', 1)];
    expect(() =>
      compare(schema(false), schema(true), old, [emission('a', 1), emission('a', 2)]),
    ).toThrow('duplicate site identity');
    expect(() =>
      compare(schema(false), schema(true), old, [{ ...emission('a', 1), siteId: '' }]),
    ).toThrow('invalid site identity');
    expect(() => compare(schema(false), schema(true), old, [])).toThrow(
      'incomplete emission inventory',
    );
    const incomplete = { complete: false, events: schema(false).events };
    expect(compare(incomplete, schema(true), old, [emission('a', 1)]).status).toBe('inconclusive');
  });
});
