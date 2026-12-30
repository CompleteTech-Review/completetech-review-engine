import { describe, expect, it } from 'vitest';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import { compareAnalyticsEmissionRegressions } from '../src/analytics-emission-regressions.js';

const prop = (name: string, type = 'string', required = false) => ({ name, type, required });
const eventDecl = (name: string, properties = [prop('id', 'string', true)]) => ({
  name,
  properties,
});
const schema = (...events: ReturnType<typeof eventDecl>[]): AnalyticsEventInventory => ({
  complete: true,
  events,
});
const emission = (
  event: string,
  path: string,
  line: number,
  properties: { name: string; type: string }[] = [{ name: 'id', type: 'string' }],
  hasDynamicProperties = false,
) => ({ event, path, line, properties, hasDynamicProperties });
const compare = (
  before: AnalyticsEventInventory,
  after: AnalyticsEventInventory,
  emissions: ReturnType<typeof emission>[],
) => compareAnalyticsEmissionRegressions({ before, after, emissions });

describe('analytics emission regressions', () => {
  it('finds newly required-property failures only at affected callers and preserves old failures', () => {
    const before = schema(eventDecl('checkout'));
    const after = schema(
      eventDecl('checkout', [prop('id', 'string', true), prop('currency', 'string', true)]),
    );
    const result = compare(before, after, [
      emission('checkout', 'src/one.ts', 10),
      emission('checkout', 'src/two.ts', 20, [
        { name: 'id', type: 'string' },
        { name: 'currency', type: 'string' },
      ]),
      emission('checkout', 'src/three.ts', 30, [{ name: 'id', type: 'number' }]),
    ]);
    expect(
      result.newFailures.map(({ diagnostic }) => [
        diagnostic.code,
        diagnostic.path,
        diagnostic.code === 'missing-required-property' ? diagnostic.property : '',
      ]),
    ).toEqual([
      ['missing-required-property', 'src/one.ts', 'currency'],
      ['missing-required-property', 'src/three.ts', 'currency'],
    ]);
    expect(result.persistentFailures.map(({ diagnostic }) => diagnostic.code)).toEqual([
      'incompatible-property-type',
    ]);
    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('detects changed type failures and an event removed from the new schema', () => {
    const before = schema(
      eventDecl('typed', [prop('id', 'string', true), prop('value', 'string', true)]),
      eventDecl('removed'),
    );
    const after = schema(
      eventDecl('typed', [prop('id', 'string', true), prop('value', 'number', true)]),
    );
    const result = compare(before, after, [
      emission('typed', 'src/a.ts', 1, [
        { name: 'id', type: 'string' },
        { name: 'value', type: 'string' },
      ]),
      emission('removed', 'src/b.ts', 2),
    ]);
    expect(result.newFailures.map(({ diagnostic }) => diagnostic.code)).toEqual([
      'incompatible-property-type',
      'undeclared-event',
    ]);
    expect(result.persistentFailures).toEqual([]);
  });

  it('keeps dynamic and incomplete-schema uncertainty in both revisions', () => {
    const before: AnalyticsEventInventory = { complete: false, events: [eventDecl('checkout')] };
    const after: AnalyticsEventInventory = {
      complete: false,
      events: [
        eventDecl('checkout', [prop('id', 'string', true), prop('currency', 'string', true)]),
      ],
    };
    const result = compare(before, after, [
      emission('checkout', 'src/dynamic.ts', 8, [], true),
      emission('unknown', 'src/unknown.ts', 9, []),
    ]);
    expect(result.status).toBe('inconclusive');
    expect(
      result.newFailures.some(
        ({ diagnostic }) =>
          diagnostic.code === 'inconclusive' && diagnostic.reason === 'dynamic-properties',
      ),
    ).toBe(true);
    expect(
      result.persistentFailures.filter(
        ({ diagnostic }) =>
          diagnostic.code === 'inconclusive' && diagnostic.reason === 'incomplete-schema',
      ),
    ).toHaveLength(2);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('uses exact event and call-site identity, and is deterministic under reordered inputs', () => {
    const before = schema(eventDecl('alpha'), eventDecl('beta'));
    const after = schema(
      eventDecl('alpha', [prop('id', 'string', true), prop('required', 'string', true)]),
      eventDecl('beta', [prop('id', 'string', true), prop('required', 'string', true)]),
    );
    const emissions = [
      emission('alpha', 'src/shared.ts', 12),
      emission('beta', 'src/shared.ts', 12),
    ];
    const first = compare(before, after, emissions);
    const second = compare(
      { ...before, events: [...before.events].reverse() },
      { ...after, events: [...after.events].reverse() },
      [...emissions].reverse(),
    );
    expect(first).toEqual(second);
    expect(
      first.newFailures.map(({ diagnostic }) => [
        diagnostic.event,
        diagnostic.path,
        diagnostic.line,
      ]),
    ).toEqual([
      ['alpha', 'src/shared.ts', 12],
      ['beta', 'src/shared.ts', 12],
    ]);
    expect(() => compare(before, after, [emissions[0]!, emissions[0]!])).toThrow(
      'duplicate event emission',
    );
  });

  it('does not retain values and matches persistent failures by diagnostic kind', () => {
    const inv = schema(eventDecl('checkout', [prop('id', 'number', true)]));
    const raw = {
      ...emission('checkout', 'src/a.ts', 5, [{ name: 'id', type: 'string' }]),
      secret: 'private-value',
    };
    const result = compare(inv, inv, [raw]);
    expect(result.newFailures).toEqual([]);
    expect(result.persistentFailures).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('private-value');
    expect(result.persistentFailures[0]?.diagnostic.evidenceLevel).toBe('model_inferred');
  });
});
