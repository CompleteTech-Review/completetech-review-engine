import { describe, expect, it } from 'vitest';
import { compareAnalyticsNullabilityDelta } from '../src/analytics-nullability-delta.js';

const property = (
  name: string,
  nullability: 'nullable' | 'non-null' | 'unknown' = 'non-null',
  required = true,
  type = 'string',
) => ({ name, type, required, nullability });
const event = (name: string, properties = [property('id')]) => ({ name, properties });
const inventory = (...events: ReturnType<typeof event>[]) => ({ complete: true, events });
const compare = (before: unknown, after: unknown) =>
  compareAnalyticsNullabilityDelta({ before: before as never, after: after as never });

describe('analytics nullability delta', () => {
  it('reports a retained required property that changes from non-null to nullable', () => {
    expect(
      compare(
        inventory(event('checkout', [property('customer_id', 'non-null')])),
        inventory(event('checkout', [property('customer_id', 'nullable')])),
      ),
    ).toMatchObject({
      status: 'complete',
      observations: [
        {
          code: 'required-property-became-nullable',
          event: 'checkout',
          property: 'customer_id',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keys same-named fields by event and ignores optional fields and the reversed change', () => {
    const result = compare(
      inventory(
        event('created', [property('id', 'non-null'), property('note', 'non-null', false)]),
        event('deleted', [property('id', 'nullable')]),
      ),
      inventory(
        event('deleted', [property('id', 'non-null')]),
        event('created', [property('id', 'nullable'), property('note', 'nullable', false)]),
      ),
    );
    expect(result.observations).toEqual([
      {
        code: 'required-property-became-nullable',
        event: 'created',
        property: 'id',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('marks unknown declarations inconclusive and reports no speculative finding', () => {
    const result = compare(
      inventory(event('checkout', [property('customer_id', 'unknown')])),
      inventory(event('checkout', [property('customer_id', 'nullable')])),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      observations: [
        {
          code: 'inconclusive',
          reason: 'unknown-nullability',
          event: 'checkout',
          property: 'customer_id',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps partial inventories inconclusive without comparing declarations', () => {
    const partial = {
      ...inventory(event('checkout', [property('customer_id', 'non-null')])),
      complete: false,
    };
    expect(
      compare(partial, inventory(event('checkout', [property('customer_id', 'nullable')]))),
    ).toMatchObject({
      status: 'inconclusive',
      observations: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    });
  });

  it('rejects conflicting duplicate property declarations', () => {
    const conflicting = inventory(
      event('checkout', [property('customer_id', 'non-null'), property('customer_id', 'nullable')]),
    );
    expect(() => compare(conflicting, inventory(event('checkout')))).toThrow(
      'duplicate property declaration',
    );
  });

  it('sorts observations deterministically and does not retain raw values', () => {
    const before = inventory(
      event('z', [property('token', 'non-null')]),
      event('a', [property('customer_id', 'non-null')]),
    );
    const after = inventory(
      event('a', [property('customer_id', 'nullable')]),
      event('z', [property('token', 'nullable')]),
    );
    const snapshot = structuredClone({ before, after });
    const result = compare(before, after);
    expect(result).toEqual(compare(inventory(...before.events.slice().reverse()), after));
    expect(result.observations.map((observation) => observation.event)).toEqual(['a', 'z']);
    expect(JSON.stringify(result)).not.toContain('raw event value');
    expect({ before, after }).toEqual(snapshot);
  });
});
