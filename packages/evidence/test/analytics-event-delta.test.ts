import { describe, expect, it } from 'vitest';
import { compareAnalyticsEventSchemas } from '../src/analytics-event-delta.js';

const property = (name: string, type = 'string', required = false) => ({ name, type, required });
const event = (name: string, properties = [property('id', 'string', true)]) => ({
  name,
  properties,
});
const inventory = (...events: ReturnType<typeof event>[]) => ({ complete: true, events });
const compare = (before: unknown, after: unknown) =>
  compareAnalyticsEventSchemas({ before: before as never, after: after as never });

describe('analytics event delta', () => {
  it('returns no findings for unchanged and reordered declarations', () => {
    const before = inventory(
      event('checkout', [property('id', 'string', true), property('source')]),
    );
    const after = inventory(
      event('checkout', [property('source'), property('id', 'string', true)]),
    );
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(compare(inventory(event('b')), inventory(event('a'))).diagnostics).toEqual([
      { code: 'removed-event', event: 'b', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('reports removed events and newly required properties, while optional additions are compatible', () => {
    const result = compare(
      inventory(event('removed'), event('checkout', [property('id', 'string', true)])),
      inventory(
        event('checkout', [
          property('id', 'string', true),
          property('region', 'string', false),
          property('currency', 'string', true),
        ]),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'new-required-property',
        event: 'checkout',
        property: 'currency',
        evidenceLevel: 'model_inferred',
      },
      { code: 'removed-event', event: 'removed', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('reports an existing optional property that becomes required', () => {
    const result = compare(
      inventory(event('checkout', [property('region', 'string', false)])),
      inventory(event('checkout', [property('region', 'string', true)])),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'new-required-property',
        event: 'checkout',
        property: 'region',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports both a new requirement and a type change on the same property', () => {
    const result = compare(
      inventory(event('checkout', [property('region', 'string', false)])),
      inventory(event('checkout', [property('region', 'number', true)])),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'new-required-property',
        event: 'checkout',
        property: 'region',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'changed-property-type',
        event: 'checkout',
        property: 'region',
        beforeType: 'string',
        afterType: 'number',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports declared type changes by full event and property identity', () => {
    const result = compare(
      inventory(
        event('created', [property('id', 'string', true)]),
        event('deleted', [property('id', 'string', true)]),
      ),
      inventory(
        event('deleted', [property('id', 'number', true)]),
        event('created', [property('id', 'boolean', true)]),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-property-type',
        event: 'created',
        property: 'id',
        beforeType: 'string',
        afterType: 'boolean',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'changed-property-type',
        event: 'deleted',
        property: 'id',
        beforeType: 'string',
        afterType: 'number',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats corrected revisions and newly added events as having no compatible-subset finding', () => {
    const base = inventory(event('signup', [property('user_id', 'string', true)]));
    const corrected = inventory(
      event('signup', [property('user_id', 'string', true)]),
      event('help_opened'),
    );
    expect(compare(base, corrected).diagnostics).toEqual([]);
  });

  it('marks partial inventories inconclusive without speculative deltas', () => {
    const result = compare(inventory(event('checkout')), {
      complete: false,
      events: [event('checkout', [property('new', 'string', true)])],
    });
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('rejects duplicate declarations, invalid identifiers, malformed types, and oversized inputs', () => {
    const valid = inventory(event('checkout'));
    for (const events of [
      [event('checkout'), event('checkout')],
      [event('bad name')],
      [event('checkout', [property('id'), property('id')])],
      [event('checkout', [property('id', 'string;payload')])],
    ])
      expect(() => compare(valid, inventory(...events))).toThrow();
    expect(() =>
      compare(valid, inventory(...Array.from({ length: 1001 }, (_, i) => event(`event_${i}`)))),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        valid,
        inventory(
          event(
            'checkout',
            Array.from({ length: 10001 }, (_, i) => property(`p_${i}`)),
          ),
        ),
      ),
    ).toThrow('invalid or oversized input');
  });

  it('is deterministic, does not mutate input, and never includes payload values', () => {
    const before = inventory(
      event('z', [property('id', 'string', true)]),
      event('a', [property('id', 'string', true)]),
    );
    const after = inventory(
      event('a', [property('id', 'number', true)]),
      event('z', [property('id', 'string', true)]),
    );
    const snapshot = structuredClone({ before, after });
    const result = compare(before, after);
    expect(result).toEqual(compare(inventory(...before.events.slice().reverse()), after));
    expect({ before, after }).toEqual(snapshot);
    expect(JSON.stringify(result)).not.toContain('payload value');
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
