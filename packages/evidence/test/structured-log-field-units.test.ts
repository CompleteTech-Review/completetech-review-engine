import { describe, expect, it } from 'vitest';
import {
  KNOWN_LOG_FIELD_UNITS,
  STRUCTURED_LOG_FIELD_UNITS_VERSION,
  compareStructuredLogFieldUnits,
  type StructuredLogFieldUnitsInput,
  type StructuredLogUnitInventory,
} from '../src/structured-log-field-units.js';

function inventory(
  overrides: Partial<StructuredLogUnitInventory> = {},
): StructuredLogUnitInventory {
  return {
    source: 'signalwatch/static-schema',
    version: '1.0.0',
    complete: true,
    events: [
      {
        name: 'http.request',
        fields: [
          { name: 'duration', type: 'number', unit: 'ms' },
          { name: 'status', type: 'number', unit: 'count' },
          { name: 'requestId', type: 'string' },
        ],
      },
      {
        name: 'upload.finish',
        fields: [
          { name: 'sizeBytes', type: 'number', unit: 'bytes' },
          { name: 'ok', type: 'boolean' },
        ],
      },
    ],
    ...overrides,
  };
}

describe('structured log field units', () => {
  it('detects a duration moving from ms to s while leaving unchanged bytes in another event silent', () => {
    const before = inventory({
      source: 'repo/base-schema.json',
      version: '1.0.0',
    });
    const after = inventory({
      source: 'repo/head-schema.json',
      version: '1.1.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'duration', type: 'number', unit: 's' },
            { name: 'status', type: 'number', unit: 'count' },
            { name: 'requestId', type: 'string' },
          ],
        },
        {
          name: 'upload.finish',
          fields: [
            { name: 'sizeBytes', type: 'number', unit: 'bytes' },
            { name: 'ok', type: 'boolean' },
          ],
        },
      ],
    });

    const result = compareStructuredLogFieldUnits({ before, after });

    expect(result).toEqual({
      comparatorVersion: STRUCTURED_LOG_FIELD_UNITS_VERSION,
      beforeSource: 'repo/base-schema.json',
      afterSource: 'repo/head-schema.json',
      beforeVersion: '1.0.0',
      afterVersion: '1.1.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      changes: [
        {
          code: 'field-unit-changed',
          event: 'http.request',
          field: 'duration',
          beforeUnit: 'ms',
          afterUnit: 's',
        },
      ],
      unresolved: [],
    });
    expect(KNOWN_LOG_FIELD_UNITS).toContain('ms');
    expect(KNOWN_LOG_FIELD_UNITS).toContain('s');
    expect(KNOWN_LOG_FIELD_UNITS).toContain('bytes');
  });

  it('separates unavailable unit metadata and unknown aliases from known changes without guessing from suffixes', () => {
    const before = inventory({
      version: '2.0.0',
      events: [
        {
          name: 'job.run',
          fields: [
            { name: 'durationMs', type: 'number' },
            { name: 'latency', type: 'number', unit: 'msec' },
            { name: 'payloadBytes', type: 'number', unit: 'bytes' },
          ],
        },
      ],
    });
    const after = inventory({
      version: '2.1.0',
      events: [
        {
          name: 'job.run',
          fields: [
            { name: 'durationMs', type: 'number', unit: 's' },
            { name: 'latency', type: 'number', unit: 's' },
            { name: 'payloadBytes', type: 'number', unit: 'kib' },
          ],
        },
      ],
    });

    const result = compareStructuredLogFieldUnits({ before, after });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.changes).toEqual([
      {
        code: 'field-unit-changed',
        event: 'job.run',
        field: 'payloadBytes',
        beforeUnit: 'bytes',
        afterUnit: 'kib',
      },
    ]);
    expect(result.unresolved).toEqual([
      {
        code: 'unavailable-unit',
        side: 'before',
        event: 'job.run',
        field: 'durationMs',
      },
      {
        code: 'unknown-unit-alias',
        side: 'before',
        event: 'job.run',
        field: 'latency',
        unit: 'msec',
      },
    ]);
  });

  it('reports numeric field type changes separately and ignores non-numeric-only fields', () => {
    const before = inventory({
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'duration', type: 'number', unit: 'ms' },
            { name: 'status', type: 'string' },
            { name: 'traceId', type: 'string' },
          ],
        },
      ],
    });
    const after = inventory({
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'duration', type: 'string' },
            { name: 'status', type: 'number', unit: 'count' },
            { name: 'traceId', type: 'boolean' },
          ],
        },
      ],
    });

    const result = compareStructuredLogFieldUnits({ before, after });

    expect(result.changes).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        code: 'field-type-changed',
        event: 'http.request',
        field: 'duration',
        beforeType: 'number',
        afterType: 'string',
      },
      {
        code: 'field-type-changed',
        event: 'http.request',
        field: 'status',
        beforeType: 'string',
        afterType: 'number',
      },
    ]);
  });

  it('handles exact event and field identities independently without cross-event leakage', () => {
    const before = inventory({
      events: [
        { name: 'event.alpha', fields: [{ name: 'size', type: 'number', unit: 'bytes' }] },
        { name: 'event.beta', fields: [{ name: 'size', type: 'number', unit: 'bytes' }] },
      ],
    });
    const after = inventory({
      version: '1.2.0',
      events: [
        { name: 'event.alpha', fields: [{ name: 'size', type: 'number', unit: 'mib' }] },
        { name: 'event.beta', fields: [{ name: 'size', type: 'number', unit: 'bytes' }] },
        { name: 'event.ALPHA', fields: [{ name: 'size', type: 'number', unit: 's' }] },
      ],
    });

    const result = compareStructuredLogFieldUnits({ before, after });

    expect(result.changes).toEqual([
      {
        code: 'field-unit-changed',
        event: 'event.alpha',
        field: 'size',
        beforeUnit: 'bytes',
        afterUnit: 'mib',
      },
    ]);
    expect(result.unresolved).toEqual([]);
  });

  it('returns inconclusive for partial inventories while preserving sources, versions and static ceiling', () => {
    const before = inventory({ source: 'source/a', version: '1.0.0', complete: false });
    const after = inventory({ source: 'source/b', version: '2.0.0', complete: true });

    expect(compareStructuredLogFieldUnits({ before, after })).toEqual({
      comparatorVersion: STRUCTURED_LOG_FIELD_UNITS_VERSION,
      beforeSource: 'source/a',
      afterSource: 'source/b',
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      changes: [],
      unresolved: [{ code: 'incomplete-inventory', side: 'before' }],
    });

    const bothIncomplete = compareStructuredLogFieldUnits({
      before: inventory({ source: 'source/a', version: '1.0.0', complete: false }),
      after: inventory({ source: 'source/b', version: '2.0.0', complete: false }),
    });

    expect(bothIncomplete.status).toBe('inconclusive');
    expect(bothIncomplete.unresolved).toEqual([
      { code: 'incomplete-inventory', side: 'after' },
      { code: 'incomplete-inventory', side: 'before' },
    ]);
  });

  it('produces stable sorted ordering regardless of input order and does not mutate inputs', () => {
    const before = inventory({
      events: [
        {
          name: 'z.event',
          fields: [
            { name: 'zField', type: 'number', unit: 'ms' },
            { name: 'aField', type: 'number' },
          ],
        },
        {
          name: 'a.event',
          fields: [
            { name: 'bField', type: 'number', unit: 'bytes' },
            { name: 'aField', type: 'number', unit: 'ms' },
          ],
        },
      ],
    });
    const reversedBefore = inventory({
      events: [...before.events]
        .reverse()
        .map((event) => ({ ...event, fields: [...event.fields].reverse() })),
    });
    const after = inventory({
      version: '2.0.0',
      events: [
        {
          name: 'z.event',
          fields: [
            { name: 'zField', type: 'number', unit: 's' },
            { name: 'aField', type: 'number', unit: 's' },
          ],
        },
        {
          name: 'a.event',
          fields: [
            { name: 'bField', type: 'number', unit: 'kib' },
            { name: 'aField', type: 'number', unit: 's' },
          ],
        },
      ],
    });

    const snapshot = structuredClone({ before, after });
    const first = compareStructuredLogFieldUnits({ before, after });
    const second = compareStructuredLogFieldUnits({ before: reversedBefore, after });

    expect(first).toEqual(second);
    expect(first.changes.map((c) => `${c.event}.${c.field}`)).toEqual([
      'a.event.aField',
      'a.event.bField',
      'z.event.zField',
    ]);
    expect({ before, after }).toEqual(snapshot);
  });

  it('rejects duplicate events, duplicate fields, non-numeric units and malformed inputs even when incomplete', () => {
    const dupEvent = inventory({
      complete: false,
      events: [
        { name: 'dup.event', fields: [] },
        { name: 'dup.event', fields: [] },
      ],
    });
    expect(() => compareStructuredLogFieldUnits({ before: dupEvent, after: inventory() })).toThrow(
      'invalid input',
    );

    const dupField = inventory({
      complete: false,
      events: [
        {
          name: 'ev',
          fields: [
            { name: 'duration', type: 'number', unit: 'ms' },
            { name: 'duration', type: 'number', unit: 's' },
          ],
        },
      ],
    });
    expect(() => compareStructuredLogFieldUnits({ before: inventory(), after: dupField })).toThrow(
      'invalid input',
    );

    const unitOnString = inventory({
      events: [
        {
          name: 'ev',
          fields: [{ name: 'label', type: 'string', unit: 'ms' }],
        },
      ],
    });
    expect(() =>
      compareStructuredLogFieldUnits({ before: unitOnString, after: inventory() }),
    ).toThrow('invalid input');

    const badSource = inventory({ source: '' });
    expect(() => compareStructuredLogFieldUnits({ before: badSource, after: inventory() })).toThrow(
      'invalid input',
    );

    const badVersion = inventory({ version: '../bad' });
    expect(() =>
      compareStructuredLogFieldUnits({ before: inventory(), after: badVersion }),
    ).toThrow('invalid input');

    const badUnit = inventory({
      events: [
        {
          name: 'ev',
          fields: [{ name: 'duration', type: 'number', unit: '123-bad' }],
        },
      ],
    });
    expect(() => compareStructuredLogFieldUnits({ before: badUnit, after: inventory() })).toThrow(
      'invalid input',
    );

    expect(() =>
      compareStructuredLogFieldUnits(null as unknown as StructuredLogFieldUnitsInput),
    ).toThrow('invalid input');
  });

  it('does not retain extra payload properties from caller objects', () => {
    const before = {
      ...inventory({
        events: [
          {
            name: 'http.request',
            fields: [
              {
                name: 'duration',
                type: 'number',
                unit: 'ms',
                value: 1500,
                payload: 'secret-log-body',
              } as StructuredLogUnitInventory['events'][number]['fields'][number],
            ],
          },
        ],
      }),
    };
    const after = inventory({
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [{ name: 'duration', type: 'number', unit: 's' }],
        },
      ],
    });

    const serialized = JSON.stringify(compareStructuredLogFieldUnits({ before, after }));
    expect(serialized).not.toContain('secret-log-body');
    expect(serialized).not.toContain('1500');
  });
});
