import { describe, expect, it } from 'vitest';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import {
  ANALYTICS_UNDECLARED_PROPERTIES_VERSION,
  observeAnalyticsUndeclaredProperties,
} from '../src/analytics-undeclared-properties.js';

const property = (name: string, type = 'string', required = false) => ({ name, type, required });
const declaration = (name: string, properties = [property('id', 'string', true)]) => ({
  name,
  properties,
});
const inventory = (...events: ReturnType<typeof declaration>[]): AnalyticsEventInventory => ({
  complete: true,
  events,
});
const emitted = (name: string, type = 'string') => ({ name, type });
const emission = (
  event: string,
  path: string,
  line: number,
  properties: ReturnType<typeof emitted>[],
  hasDynamicProperties = false,
) => ({
  event,
  path,
  line,
  properties,
  hasDynamicProperties,
});

describe('analytics undeclared properties', () => {
  it('reports explicit extra names on known events with file and line attribution', () => {
    const result = observeAnalyticsUndeclaredProperties({
      schema: inventory(
        declaration('checkout', [property('id', 'string', true), property('coupon')]),
      ),
      emissions: [
        emission('checkout', 'src/cart.ts', 17, [
          emitted('id'),
          emitted('couopn'),
          emitted('debug'),
        ]),
      ],
    });
    expect(result).toEqual({
      validatorVersion: ANALYTICS_UNDECLARED_PROPERTIES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      observations: [
        {
          code: 'undeclared-property',
          event: 'checkout',
          property: 'couopn',
          path: 'src/cart.ts',
          line: 17,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'undeclared-property',
          event: 'checkout',
          property: 'debug',
          path: 'src/cart.ts',
          line: 17,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('accepts omitted optional declared properties and ignores unknown events', () => {
    const result = observeAnalyticsUndeclaredProperties({
      schema: inventory(declaration('known', [property('id', 'string', true), property('note')])),
      emissions: [
        emission('known', 'src/a.ts', 2, [emitted('id')]),
        emission('other', 'src/b.ts', 4, [emitted('extra')]),
      ],
    });
    expect(result).toMatchObject({ status: 'complete', observations: [] });
  });

  it('marks extra names inconclusive when schema coverage is incomplete', () => {
    const schema: AnalyticsEventInventory = { complete: false, events: [declaration('known')] };
    const result = observeAnalyticsUndeclaredProperties({
      schema,
      emissions: [emission('known', 'src/flow.ts', 8, [emitted('id'), emitted('maybe_new')])],
    });
    expect(result).toEqual({
      validatorVersion: ANALYTICS_UNDECLARED_PROPERTIES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      observations: [
        {
          code: 'inconclusive',
          reason: 'incomplete-schema',
          event: 'known',
          property: 'maybe_new',
          path: 'src/flow.ts',
          line: 8,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('checks explicit names alongside dynamic spreads without inferring spread contents', () => {
    const result = observeAnalyticsUndeclaredProperties({
      schema: inventory(declaration('known')),
      emissions: [
        emission('known', 'src/dynamic.ts', 11, [emitted('id'), emitted('explicit_extra')], true),
      ],
    });
    expect(result.observations).toEqual([
      {
        code: 'undeclared-property',
        event: 'known',
        property: 'explicit_extra',
        path: 'src/dynamic.ts',
        line: 11,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('sorts deterministically and does not retain property values or mutate inputs', () => {
    const schema = inventory(declaration('z_event'), declaration('a_event'));
    const entries = [
      {
        event: 'z_event',
        path: 'src/z.ts',
        line: 9,
        properties: [{ name: 'extra_z', type: 'string', value: 'private-value' }],
        hasDynamicProperties: false,
      },
      {
        event: 'a_event',
        path: 'src/a.ts',
        line: 3,
        properties: [{ name: 'extra_a', type: 'number' }],
        hasDynamicProperties: false,
      },
    ];
    const snapshot = structuredClone({ schema, entries });
    const first = observeAnalyticsUndeclaredProperties({ schema, emissions: entries });
    const second = observeAnalyticsUndeclaredProperties({
      schema: { ...schema, events: [...schema.events].reverse() },
      emissions: [...entries].reverse(),
    });
    expect(first).toEqual(second);
    expect({ schema, entries }).toEqual(snapshot);
    expect(JSON.stringify(first)).not.toContain('private-value');
  });

  it('rejects duplicate declarations and duplicate emission names', () => {
    expect(() =>
      observeAnalyticsUndeclaredProperties({
        schema: inventory(declaration('known'), declaration('known')),
        emissions: [],
      }),
    ).toThrow('duplicate event declaration');
    expect(() =>
      observeAnalyticsUndeclaredProperties({
        schema: inventory(declaration('known', [property('x'), property('x')])),
        emissions: [],
      }),
    ).toThrow('duplicate property declaration');
    expect(() =>
      observeAnalyticsUndeclaredProperties({
        schema: inventory(declaration('known')),
        emissions: [emission('known', 'src/a.ts', 1, [emitted('x'), emitted('x')])],
      }),
    ).toThrow('duplicate emitted property');
  });

  it('enforces existing event, emission, and property bounds', () => {
    expect(() =>
      observeAnalyticsUndeclaredProperties({
        schema: inventory(...Array.from({ length: 1001 }, (_, i) => declaration(`event_${i}`))),
        emissions: [],
      }),
    ).toThrow('invalid or oversized input');
    expect(() =>
      observeAnalyticsUndeclaredProperties({
        schema: inventory(declaration('known')),
        emissions: Array.from({ length: 1001 }, (_, i) => emission('known', 'src/a.ts', i + 1, [])),
      }),
    ).toThrow('invalid or oversized input');
    expect(() =>
      observeAnalyticsUndeclaredProperties({
        schema: inventory(declaration('known')),
        emissions: [
          emission(
            'known',
            'src/a.ts',
            1,
            Array.from({ length: 10001 }, (_, i) => emitted(`p_${i}`)),
          ),
        ],
      }),
    ).toThrow('invalid or oversized input');
    expect(() =>
      observeAnalyticsUndeclaredProperties({
        schema: inventory(
          declaration(
            'known',
            Array.from({ length: 10001 }, (_, i) => property(`p_${i}`)),
          ),
        ),
        emissions: [],
      }),
    ).toThrow('invalid or oversized input');
  });
});
