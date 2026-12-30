import { describe, expect, it } from 'vitest';
import { compareAnalyticsEventSchemas } from '../src/analytics-event-delta.js';

const property = (name: string, type = 'string', required = false) => ({ name, type, required });
const event = (name: string, properties = [property('id', 'string', true)]) => ({
  name,
  properties,
});
const inventory = (...events: ReturnType<typeof event>[]) => ({ complete: true, events });
const compare = (before: ReturnType<typeof inventory>, after: ReturnType<typeof inventory>) =>
  compareAnalyticsEventSchemas({ before, after });

describe('analytics event property loss', () => {
  it('reports deleted required properties and required-to-optional changes separately', () => {
    const result = compare(
      inventory(
        event('checkout', [
          property('amount', 'number', true),
          property('currency', 'string', true),
          property('coupon', 'string', false),
          property('id', 'string', true),
        ]),
      ),
      inventory(
        event('checkout', [property('currency', 'string', false), property('id', 'string', true)]),
      ),
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'removed-required-property',
          event: 'checkout',
          property: 'amount',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'property-became-optional',
          event: 'checkout',
          property: 'currency',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not emit duplicate property diagnostics for a removed event', () => {
    const result = compare(
      inventory(
        event('checkout', [
          property('amount', 'number', true),
          property('currency', 'string', true),
        ]),
      ),
      inventory(),
    );
    expect(result.diagnostics).toEqual([
      { code: 'removed-event', event: 'checkout', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('keeps same-named fields on different events independent', () => {
    const result = compare(
      inventory(
        event('checkout', [property('currency', 'string', true)]),
        event('profile', [property('currency', 'string', true)]),
        event('refund', [property('currency', 'string', true)]),
      ),
      inventory(
        event('checkout', []),
        event('profile', [property('currency', 'string', true)]),
        event('refund', [property('currency', 'string', false)]),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-required-property',
        event: 'checkout',
        property: 'currency',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'property-became-optional',
        event: 'refund',
        property: 'currency',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports both becoming optional and a type change on the same property', () => {
    const result = compare(
      inventory(event('checkout', [property('amount', 'string', true)])),
      inventory(event('checkout', [property('amount', 'number', false)])),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'property-became-optional',
        event: 'checkout',
        property: 'amount',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'changed-property-type',
        event: 'checkout',
        property: 'amount',
        beforeType: 'string',
        afterType: 'number',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('preserves optional additions, required additions, optional-to-required, and type changes', () => {
    const result = compare(
      inventory(
        event('checkout', [
          property('amount', 'number', true),
          property('region', 'string', false),
          property('source', 'string', true),
        ]),
      ),
      inventory(
        event('checkout', [
          property('amount', 'string', true),
          property('currency', 'string', true),
          property('locale', 'string', false),
          property('region', 'string', true),
        ]),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-property-type',
        event: 'checkout',
        property: 'amount',
        beforeType: 'number',
        afterType: 'string',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'new-required-property',
        event: 'checkout',
        property: 'currency',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'new-required-property',
        event: 'checkout',
        property: 'region',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-required-property',
        event: 'checkout',
        property: 'source',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns no diagnostics for exact restoration of previously lost properties', () => {
    const baseline = inventory(
      event('checkout', [
        property('amount', 'number', true),
        property('currency', 'string', true),
        property('note', 'string', false),
      ]),
    );
    const regressed = inventory(
      event('checkout', [property('currency', 'string', false), property('note', 'string', false)]),
    );
    const restored = structuredClone(baseline);
    expect(compare(baseline, regressed).diagnostics).toHaveLength(2);
    expect(compare(baseline, restored)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('is deterministic under input permutation and does not mutate inputs', () => {
    const before = inventory(
      event('z_event', [property('b', 'string', true), property('a', 'string', true)]),
      event('a_event', [property('y', 'string', true), property('x', 'number', true)]),
    );
    const after = inventory(
      event('a_event', [property('y', 'string', false)]),
      event('z_event', [property('b', 'string', true)]),
    );
    const beforePermuted = inventory(
      event('a_event', [property('x', 'number', true), property('y', 'string', true)]),
      event('z_event', [property('a', 'string', true), property('b', 'string', true)]),
    );
    const afterPermuted = inventory(
      event('z_event', [property('b', 'string', true)]),
      event('a_event', [property('y', 'string', false)]),
    );
    const snapshot = structuredClone({ before, after });
    const first = compare(before, after);
    const second = compare(beforePermuted, afterPermuted);
    expect(first).toEqual(second);
    expect({ before, after }).toEqual(snapshot);
    expect(first.diagnostics).toEqual([
      {
        code: 'removed-required-property',
        event: 'a_event',
        property: 'x',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'property-became-optional',
        event: 'a_event',
        property: 'y',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-required-property',
        event: 'z_event',
        property: 'a',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for partial declarations without emitting property-loss diagnostics', () => {
    const completeBefore = inventory(
      event('checkout', [property('amount', 'number', true), property('currency', 'string', true)]),
    );
    const partialAfter = {
      complete: false,
      events: [event('checkout', [property('currency', 'string', false)])],
    };
    const partialBefore = {
      complete: false,
      events: [
        event('checkout', [
          property('amount', 'number', true),
          property('currency', 'string', true),
        ]),
      ],
    };
    const completeAfter = inventory(event('checkout', []));
    expect(compare(completeBefore, partialAfter)).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(compare(partialBefore, completeAfter)).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
