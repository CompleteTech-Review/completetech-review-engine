import { describe, expect, it } from 'vitest';
import {
  LOG_FIELD_DEFAULT_DRIFT_VERSION,
  compareLogFieldDefaultDrift,
  type LogFieldDefaultDeclaration,
  type LogFieldDefaultDriftInventory,
  type LogFieldDefaultScalar,
} from '../src/log-field-default-drift.js';

const loc = (path: string, line: number) => ({ path, line });

const decl = (
  stream: string,
  consumer: string,
  path: readonly string[],
  required: boolean,
  line: number,
  defaultValue?: LogFieldDefaultScalar,
  hasDefault = defaultValue !== undefined,
  file = 'contracts/log-consumer.json',
): LogFieldDefaultDeclaration => ({
  stream,
  consumer,
  path,
  required,
  location: loc(file, line),
  ...(hasDefault && defaultValue !== undefined ? { default: defaultValue } : {}),
});

const inventory = (
  fields: readonly LogFieldDefaultDeclaration[],
  complete = true,
): LogFieldDefaultDriftInventory => ({ complete, fields });

describe('log field default drift', () => {
  it('reports changed same-type scalar defaults with both locations and no raw values', () => {
    const before = inventory([
      decl('app.events', 'billing', ['retry', 'maxAttempts'], false, 10, 3, true, 'a.json'),
      decl('app.events', 'billing', ['http', 'method'], false, 11, 'GET', true, 'a.json'),
      decl('app.events', 'billing', ['flags', 'dryRun'], false, 12, false, true, 'a.json'),
      decl(
        'app.events',
        'billing',
        ['tenant', 'secretTag'],
        false,
        13,
        'tok_old_123',
        true,
        'a.json',
      ),
    ]);
    const after = inventory([
      decl('app.events', 'billing', ['retry', 'maxAttempts'], false, 20, 5, true, 'b.json'),
      decl('app.events', 'billing', ['http', 'method'], false, 21, 'POST', true, 'b.json'),
      decl('app.events', 'billing', ['flags', 'dryRun'], false, 22, true, true, 'b.json'),
      decl(
        'app.events',
        'billing',
        ['tenant', 'secretTag'],
        false,
        23,
        'tok_new_456',
        true,
        'b.json',
      ),
    ]);

    const result = compareLogFieldDefaultDrift({ before, after });

    expect(result).toEqual({
      validatorVersion: LOG_FIELD_DEFAULT_DRIFT_VERSION,
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'default-changed',
          stream: 'app.events',
          consumer: 'billing',
          path: ['flags', 'dryRun'],
          valueType: 'boolean',
          beforeLocation: loc('a.json', 12),
          afterLocation: loc('b.json', 22),
        },
        {
          code: 'default-changed',
          stream: 'app.events',
          consumer: 'billing',
          path: ['http', 'method'],
          valueType: 'string',
          beforeLocation: loc('a.json', 11),
          afterLocation: loc('b.json', 21),
        },
        {
          code: 'default-changed',
          stream: 'app.events',
          consumer: 'billing',
          path: ['retry', 'maxAttempts'],
          valueType: 'number',
          beforeLocation: loc('a.json', 10),
          afterLocation: loc('b.json', 20),
        },
        {
          code: 'default-changed',
          stream: 'app.events',
          consumer: 'billing',
          path: ['tenant', 'secretTag'],
          valueType: 'string',
          beforeLocation: loc('a.json', 13),
          afterLocation: loc('b.json', 23),
        },
      ],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('tok_old_123');
    expect(serialized).not.toContain('tok_new_456');
    expect(serialized).not.toContain('GET');
    expect(serialized).not.toContain('POST');
  });

  it('keeps missing declarations distinct from declared false, zero, empty string, and null', () => {
    const before = inventory([
      decl('s', 'c', ['missing_to_false'], false, 1),
      decl('s', 'c', ['missing_to_zero'], false, 2),
      decl('s', 'c', ['missing_to_empty'], false, 3),
      decl('s', 'c', ['missing_to_null'], false, 4),
      decl('s', 'c', ['false_to_missing'], false, 5, false, true),
      decl('s', 'c', ['zero_to_missing'], false, 6, 0, true),
      decl('s', 'c', ['empty_to_missing'], false, 7, '', true),
      decl('s', 'c', ['null_to_missing'], false, 8, null, true),
      decl('s', 'c', ['false_to_true'], false, 9, false, true),
      decl('s', 'c', ['zero_to_one'], false, 10, 0, true),
      decl('s', 'c', ['empty_to_text'], false, 11, '', true),
    ]);
    const after = inventory([
      decl('s', 'c', ['missing_to_false'], false, 101, false, true),
      decl('s', 'c', ['missing_to_zero'], false, 102, 0, true),
      decl('s', 'c', ['missing_to_empty'], false, 103, '', true),
      decl('s', 'c', ['missing_to_null'], false, 104, null, true),
      decl('s', 'c', ['false_to_missing'], false, 105),
      decl('s', 'c', ['zero_to_missing'], false, 106),
      decl('s', 'c', ['empty_to_missing'], false, 107),
      decl('s', 'c', ['null_to_missing'], false, 108),
      decl('s', 'c', ['false_to_true'], false, 109, true, true),
      decl('s', 'c', ['zero_to_one'], false, 110, 1, true),
      decl('s', 'c', ['empty_to_text'], false, 111, 'x', true),
    ]);

    expect(compareLogFieldDefaultDrift({ before, after }).diagnostics).toEqual([
      {
        code: 'default-changed',
        stream: 's',
        consumer: 'c',
        path: ['empty_to_text'],
        valueType: 'string',
        beforeLocation: loc('contracts/log-consumer.json', 11),
        afterLocation: loc('contracts/log-consumer.json', 111),
      },
      {
        code: 'default-changed',
        stream: 's',
        consumer: 'c',
        path: ['false_to_true'],
        valueType: 'boolean',
        beforeLocation: loc('contracts/log-consumer.json', 9),
        afterLocation: loc('contracts/log-consumer.json', 109),
      },
      {
        code: 'default-changed',
        stream: 's',
        consumer: 'c',
        path: ['zero_to_one'],
        valueType: 'number',
        beforeLocation: loc('contracts/log-consumer.json', 10),
        afterLocation: loc('contracts/log-consumer.json', 110),
      },
    ]);
  });

  it('ignores unchanged defaults including falsy values and null', () => {
    const fields = [
      decl('s', 'c', ['b'], false, 1, false, true),
      decl('s', 'c', ['n'], false, 2, 0, true),
      decl('s', 'c', ['negZero'], false, 3, -0, true),
      decl('s', 'c', ['str'], false, 4, '', true),
      decl('s', 'c', ['nil'], false, 5, null, true),
    ];
    const afterFields = [
      decl('s', 'c', ['b'], false, 11, false, true),
      decl('s', 'c', ['n'], false, 12, 0, true),
      decl('s', 'c', ['negZero'], false, 13, 0, true),
      decl('s', 'c', ['str'], false, 14, '', true),
      decl('s', 'c', ['nil'], false, 15, null, true),
    ];

    expect(
      compareLogFieldDefaultDrift({
        before: inventory(fields),
        after: inventory(afterFields),
      }).diagnostics,
    ).toEqual([]);
  });

  it('compares numeric strings as strings and skips cross-type default changes', () => {
    const before = inventory([
      decl('s', 'c', ['num_str_changed'], false, 1, '42', true),
      decl('s', 'c', ['num_str_unchanged'], false, 2, '007', true),
      decl('s', 'c', ['str_to_num'], false, 3, '42', true),
      decl('s', 'c', ['num_to_bool'], false, 4, 0, true),
      decl('s', 'c', ['null_to_empty'], false, 5, null, true),
      decl('s', 'c', ['null_to_false'], false, 6, null, true),
    ]);
    const after = inventory([
      decl('s', 'c', ['num_str_changed'], false, 11, '42.0', true),
      decl('s', 'c', ['num_str_unchanged'], false, 12, '007', true),
      decl('s', 'c', ['str_to_num'], false, 13, 42, true),
      decl('s', 'c', ['num_to_bool'], false, 14, false, true),
      decl('s', 'c', ['null_to_empty'], false, 15, '', true),
      decl('s', 'c', ['null_to_false'], false, 16, false, true),
    ]);

    expect(compareLogFieldDefaultDrift({ before, after }).diagnostics).toEqual([
      {
        code: 'default-changed',
        stream: 's',
        consumer: 'c',
        path: ['num_str_changed'],
        valueType: 'string',
        beforeLocation: loc('contracts/log-consumer.json', 1),
        afterLocation: loc('contracts/log-consumer.json', 11),
      },
    ]);
  });

  it('does not match same final field name under different parents or unrelated consumers', () => {
    const before = inventory([
      decl('s', 'c1', ['user', 'timeout'], false, 1, 10, true),
      decl('s', 'c1', ['timeout'], false, 2, 10, true),
      decl('s', 'unrelated', ['a', 'b'], false, 3, 'old', true),
      decl('other_stream', 'c1', ['a', 'b'], false, 4, 'old', true),
    ]);
    const after = inventory([
      decl('s', 'c1', ['request', 'timeout'], false, 11, 20, true),
      decl('s', 'c1', ['nested', 'timeout'], false, 12, 20, true),
      decl('s', 'different_consumer', ['a', 'b'], false, 13, 'new', true),
      decl('different_stream', 'c1', ['a', 'b'], false, 14, 'new', true),
    ]);

    expect(compareLogFieldDefaultDrift({ before, after }).diagnostics).toEqual([]);
  });

  it('skips fields when requiredness changes or field is required on either side', () => {
    const before = inventory([
      decl('s', 'c', ['opt_to_req'], false, 1, 1, true),
      decl('s', 'c', ['req_to_opt'], true, 2, 1, true),
      decl('s', 'c', ['always_req'], true, 3, 1, true),
    ]);
    const after = inventory([
      decl('s', 'c', ['opt_to_req'], true, 11, 2, true),
      decl('s', 'c', ['req_to_opt'], false, 12, 2, true),
      decl('s', 'c', ['always_req'], true, 13, 2, true),
    ]);

    expect(compareLogFieldDefaultDrift({ before, after }).diagnostics).toEqual([]);
  });

  it('produces deterministic output regardless of input order', () => {
    const a = decl('stream.b', 'consumer.z', ['x', 'y'], false, 1, 1, true);
    const b = decl('stream.a', 'consumer.b', ['z'], false, 2, 'a', true);
    const c = decl('stream.a', 'consumer.a', ['a', 'b'], false, 3, false, true);

    const a2 = decl('stream.b', 'consumer.z', ['x', 'y'], false, 11, 2, true);
    const b2 = decl('stream.a', 'consumer.b', ['z'], false, 12, 'b', true);
    const c2 = decl('stream.a', 'consumer.a', ['a', 'b'], false, 13, true, true);

    const forward = compareLogFieldDefaultDrift({
      before: inventory([a, b, c]),
      after: inventory([a2, b2, c2]),
    });
    const reversed = compareLogFieldDefaultDrift({
      before: inventory([c, a, b]),
      after: inventory([b2, c2, a2]),
    });

    expect(reversed).toEqual(forward);
    expect(forward.diagnostics.map((d) => (d.code === 'default-changed' ? d.stream : ''))).toEqual([
      'stream.a',
      'stream.a',
      'stream.b',
    ]);
  });

  it('returns inconclusive for incomplete inventories after validating both sides', () => {
    const valid = inventory([decl('s', 'c', ['x'], false, 1, 1, true)]);

    expect(
      compareLogFieldDefaultDrift({
        before: { ...valid, complete: false },
        after: valid,
      }),
    ).toEqual({
      validatorVersion: LOG_FIELD_DEFAULT_DRIFT_VERSION,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });

    expect(
      compareLogFieldDefaultDrift({
        before: valid,
        after: { ...valid, complete: false },
      }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    expect(() =>
      compareLogFieldDefaultDrift({
        before: { ...valid, complete: false },
        after: inventory([decl('bad stream', 'c', ['x'], false, 1, 1, true)]),
      }),
    ).toThrow('invalid input');
  });

  it('rejects invalid, duplicate, non-scalar, non-finite, and unsafe path inputs', () => {
    const ok = inventory([decl('s', 'c', ['x'], false, 1, 1, true)]);

    const invalidCases: unknown[] = [
      null,
      { before: ok, after: inventory([decl('s', 'c', [], false, 1, 1, true)]) },
      {
        before: ok,
        after: inventory([
          decl('s', 'c', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], false, 1, 1, true),
        ]),
      },
      { before: ok, after: inventory([decl('s', 'c', ['bad/seg'], false, 1, 1, true)]) },
      {
        before: ok,
        after: inventory([
          decl('s', 'c', ['x'], false, 1, 1, true),
          decl('s', 'c', ['x'], false, 2, 2, true),
        ]),
      },
      { before: ok, after: inventory([decl('s', 'c', ['x'], false, 0, 1, true)]) },
      {
        before: ok,
        after: inventory([decl('s', 'c', ['x'], false, 1, 1, true, '../escape.json')]),
      },
      {
        before: ok,
        after: inventory([decl('s', 'c', ['x'], false, 1, 1, true, '/abs/path.json')]),
      },
      { before: ok, after: inventory([decl('s', 'c', ['x'], false, 1, Number.NaN, true)]) },
      {
        before: ok,
        after: inventory([decl('s', 'c', ['x'], false, 1, Number.POSITIVE_INFINITY, true)]),
      },
      {
        before: ok,
        after: inventory([
          decl('s', 'c', ['x'], false, 1, {} as unknown as LogFieldDefaultScalar, true),
        ]),
      },
      {
        before: ok,
        after: inventory([
          decl('s', 'c', ['x'], false, 1, [] as unknown as LogFieldDefaultScalar, true),
        ]),
      },
      {
        before: ok,
        after: inventory([decl('s', 'c', ['x'], false, 1, 'a'.repeat(4_097), true)]),
      },
    ];

    for (const input of invalidCases) {
      expect(() =>
        compareLogFieldDefaultDrift(input as Parameters<typeof compareLogFieldDefaultDrift>[0]),
      ).toThrow('invalid input');
    }
  });
});
