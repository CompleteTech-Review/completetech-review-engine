import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_DELIMITER_CONFLICTS_VERSION,
  LOG_CONSUMER_DELIMITER_MAX_PRODUCT_SIZE,
  compareLogConsumerDelimiterConflicts,
  type LogConsumerCompositeKeyContract,
  type LogConsumerDelimiterSnapshot,
} from '../src/log-consumer-delimiter-conflicts.js';

const snapshot = (
  version: string,
  consumers: readonly LogConsumerCompositeKeyContract[],
  complete = true,
): LogConsumerDelimiterSnapshot => ({
  complete,
  version,
  consumers,
});

const contract = (
  overrides: Partial<LogConsumerCompositeKeyContract> & {
    readonly id?: string;
    readonly fields: LogConsumerCompositeKeyContract['fields'];
  },
): LogConsumerCompositeKeyContract => ({
  id: overrides.id ?? 'audit-index',
  schemaVersion: overrides.schemaVersion ?? 'consumer-1',
  encoding: overrides.encoding ?? 'unescaped-join',
  separator: overrides.separator ?? ':',
  fields: overrides.fields,
});

describe('log consumer delimiter conflicts', () => {
  it('detects a newly introduced collision caused by embedded delimiters using indices only', () => {
    const before = snapshot('1', [
      contract({
        fields: [
          { id: 'tenant', values: ['acme', 'beta'] },
          { id: 'action', values: ['read', 'write'] },
        ],
      }),
    ]);
    const after = snapshot('2', [
      contract({
        schemaVersion: 'consumer-2',
        fields: [
          { id: 'tenant', values: ['acme', 'acme:read'] },
          { id: 'action', values: ['read:x', 'x'] },
        ],
      }),
    ]);

    const result = compareLogConsumerDelimiterConflicts({ before, after });

    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_DELIMITER_CONFLICTS_VERSION,
      beforeVersion: '1',
      afterVersion: '2',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        {
          code: 'collision-introduced',
          consumerId: 'audit-index',
          schemaVersion: 'consumer-2',
          witness: {
            first: {
              entries: [
                { fieldIndex: 0, optionIndex: 0 },
                { fieldIndex: 1, optionIndex: 0 },
              ],
            },
            second: {
              entries: [
                { fieldIndex: 0, optionIndex: 1 },
                { fieldIndex: 1, optionIndex: 1 },
              ],
            },
          },
        },
      ],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('acme');
    expect(serialized).not.toContain('read');
    expect(serialized).not.toContain('acme:read:x');
  });

  it('detects collisions caused by empty string elements', () => {
    const before = snapshot('1', [
      contract({
        fields: [
          { id: 'first', values: ['a', 'b'] },
          { id: 'second', values: ['c', 'd'] },
        ],
      }),
    ]);
    const nonCollidingEmpty = snapshot('2', [
      contract({
        separator: ':',
        fields: [
          { id: 'first', values: ['', 'a'] },
          { id: 'second', values: ['a', ''] },
        ],
      }),
    ]);
    expect(
      compareLogConsumerDelimiterConflicts({ before, after: nonCollidingEmpty }).diagnostics,
    ).toEqual([]);

    const separatorAndEmpty = snapshot('3', [
      contract({
        separator: ':',
        fields: [
          { id: 'first', values: ['', ':'] },
          { id: 'second', values: [':', ''] },
        ],
      }),
    ]);
    // ('', ':') -> '::' and (':', '') -> '::'
    const emptyResult = compareLogConsumerDelimiterConflicts({
      before,
      after: separatorAndEmpty,
    });
    expect(emptyResult.status).toBe('complete');
    expect(emptyResult.diagnostics).toEqual([
      {
        code: 'collision-introduced',
        consumerId: 'audit-index',
        schemaVersion: 'consumer-1',
        witness: {
          first: {
            entries: [
              { fieldIndex: 0, optionIndex: 0 },
              { fieldIndex: 1, optionIndex: 0 },
            ],
          },
          second: {
            entries: [
              { fieldIndex: 0, optionIndex: 1 },
              { fieldIndex: 1, optionIndex: 1 },
            ],
          },
        },
      },
    ]);
  });

  it('distinguishes pre-existing ambiguity from newly introduced ambiguity', () => {
    const ambiguous = snapshot('1', [
      contract({
        fields: [
          { id: 'a', values: ['x', 'x:'] },
          { id: 'b', values: [':y', 'y'] },
        ],
      }),
    ]);
    const clean = snapshot('1', [
      contract({
        fields: [
          { id: 'a', values: ['x', 'z'] },
          { id: 'b', values: ['y', 'w'] },
        ],
      }),
    ]);

    const existing = compareLogConsumerDelimiterConflicts({ before: ambiguous, after: ambiguous });
    expect(existing.status).toBe('complete');
    expect(existing.diagnostics).toEqual([
      {
        code: 'collision-existing',
        consumerId: 'audit-index',
        schemaVersion: 'consumer-1',
        witness: {
          first: {
            entries: [
              { fieldIndex: 0, optionIndex: 0 },
              { fieldIndex: 1, optionIndex: 0 },
            ],
          },
          second: {
            entries: [
              { fieldIndex: 0, optionIndex: 1 },
              { fieldIndex: 1, optionIndex: 1 },
            ],
          },
        },
      },
    ]);

    const introduced = compareLogConsumerDelimiterConflicts({ before: clean, after: ambiguous });
    expect(introduced.diagnostics[0]?.code).toBe('collision-introduced');
  });

  it('treats a newly added colliding consumer as collision-introduced', () => {
    const before = snapshot('1', []);
    const after = snapshot('2', [
      contract({
        id: 'new-consumer',
        fields: [
          { id: 'a', values: ['x', 'x:'] },
          { id: 'b', values: [':y', 'y'] },
        ],
      }),
    ]);

    const result = compareLogConsumerDelimiterConflicts({ before, after });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'collision-introduced',
        consumerId: 'new-consumer',
        schemaVersion: 'consumer-1',
        witness: {
          first: {
            entries: [
              { fieldIndex: 0, optionIndex: 0 },
              { fieldIndex: 1, optionIndex: 0 },
            ],
          },
          second: {
            entries: [
              { fieldIndex: 0, optionIndex: 1 },
              { fieldIndex: 1, optionIndex: 1 },
            ],
          },
        },
      },
    ]);
  });

  it('respects explicit field order', () => {
    const before = snapshot('1', []);
    const collidingOrder = snapshot('2', [
      contract({
        separator: ':',
        fields: [
          { id: 'a', values: ['x', 'x:'] },
          { id: 'b', values: ['a', ':a'] },
        ],
      }),
    ]);
    const nonCollidingOrder = snapshot('2', [
      contract({
        separator: ':',
        fields: [
          { id: 'b', values: ['a', ':a'] },
          { id: 'a', values: ['x', 'x:'] },
        ],
      }),
    ]);

    expect(
      compareLogConsumerDelimiterConflicts({ before, after: collidingOrder }).diagnostics[0]?.code,
    ).toBe('collision-introduced');
    expect(
      compareLogConsumerDelimiterConflicts({ before, after: nonCollidingOrder }).diagnostics,
    ).toEqual([]);
  });

  it('skips escaped-join encodings and marks unknown encodings inconclusive', () => {
    const before = snapshot('1', []);
    const escaped = snapshot('2', [
      contract({
        id: 'escaped',
        encoding: 'escaped-join',
        fields: [
          { id: 'a', values: ['x', 'x:'] },
          { id: 'b', values: [':y', 'y'] },
        ],
      }),
    ]);
    const unknown = snapshot('2', [
      contract({
        id: 'mystery',
        encoding: 'unknown',
        fields: [
          { id: 'a', values: ['x', 'x:'] },
          { id: 'b', values: [':y', 'y'] },
        ],
      }),
    ]);

    const escapedResult = compareLogConsumerDelimiterConflicts({ before, after: escaped });
    expect(escapedResult.status).toBe('complete');
    expect(escapedResult.diagnostics).toEqual([]);

    const unknownResult = compareLogConsumerDelimiterConflicts({ before, after: unknown });
    expect(unknownResult.status).toBe('inconclusive');
    expect(unknownResult.diagnostics).toEqual([
      {
        code: 'inconclusive',
        consumerId: 'mystery',
        schemaVersion: 'consumer-1',
        reason: 'unknown-encoding',
      },
    ]);
  });

  it('marks collision inconclusive when prior encoding is unknown', () => {
    const before = snapshot('1', [
      contract({
        encoding: 'unknown',
        fields: [
          { id: 'a', values: ['x', 'y'] },
          { id: 'b', values: ['1', '2'] },
        ],
      }),
    ]);
    const after = snapshot('2', [
      contract({
        encoding: 'unescaped-join',
        fields: [
          { id: 'a', values: ['x', 'x:'] },
          { id: 'b', values: [':y', 'y'] },
        ],
      }),
    ]);

    const result = compareLogConsumerDelimiterConflicts({ before, after });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        consumerId: 'audit-index',
        schemaVersion: 'consumer-1',
        reason: 'unknown-prior-encoding',
      },
    ]);
  });

  it('returns inconclusive when product size exceeds the bound', () => {
    const values = (prefix: string, count: number): string[] =>
      Array.from({ length: count }, (_, index) => `${prefix}-${index}`);

    // 64 * 64 = 4096 (exact bound), * 2 = 8192 (over bound)
    expect(LOG_CONSUMER_DELIMITER_MAX_PRODUCT_SIZE).toBe(4_096);

    const atLimit = snapshot('1', [
      contract({
        id: 'at-limit',
        fields: [
          { id: 'a', values: values('a', 64) },
          { id: 'b', values: values('b', 64) },
        ],
      }),
    ]);
    const overLimit = snapshot('2', [
      contract({
        id: 'over-limit',
        fields: [
          { id: 'a', values: values('a', 64) },
          { id: 'b', values: values('b', 64) },
          { id: 'c', values: ['0', '1'] },
        ],
      }),
    ]);

    const atLimitResult = compareLogConsumerDelimiterConflicts({
      before: snapshot('0', []),
      after: atLimit,
    });
    expect(atLimitResult.status).toBe('complete');
    expect(atLimitResult.diagnostics).toEqual([]);

    const overLimitResult = compareLogConsumerDelimiterConflicts({
      before: snapshot('0', []),
      after: overLimit,
    });
    expect(overLimitResult.status).toBe('inconclusive');
    expect(overLimitResult.diagnostics).toEqual([
      {
        code: 'inconclusive',
        consumerId: 'over-limit',
        schemaVersion: 'consumer-1',
        reason: 'product-size-limit',
      },
    ]);
  });

  it('returns inconclusive when either snapshot is incomplete', () => {
    const result = compareLogConsumerDelimiterConflicts({
      before: snapshot('1', [], false),
      after: snapshot('2', [], true),
    });
    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_DELIMITER_CONFLICTS_VERSION,
      beforeVersion: '1',
      afterVersion: '2',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('returns deterministic witnesses and rejects duplicate domain values', () => {
    const before = snapshot('1', []);
    const after = snapshot('2', [
      contract({
        id: 'b-consumer',
        fields: [
          { id: 'a', values: ['x', 'x:'] },
          { id: 'b', values: [':y', 'y'] },
        ],
      }),
      contract({
        id: 'a-consumer',
        fields: [
          { id: 'a', values: ['m', 'm:'] },
          { id: 'b', values: [':n', 'n'] },
        ],
      }),
    ]);

    const firstRun = compareLogConsumerDelimiterConflicts({ before, after });
    const secondRun = compareLogConsumerDelimiterConflicts({ before, after });
    expect(firstRun).toEqual(secondRun);
    expect(firstRun.diagnostics.map((d) => ('consumerId' in d ? d.consumerId : ''))).toEqual([
      'a-consumer',
      'b-consumer',
    ]);

    const duplicateValues = snapshot('2', [
      contract({
        fields: [{ id: 'a', values: ['dup', 'dup'] }],
      }),
    ]);
    expect(() =>
      compareLogConsumerDelimiterConflicts({ before, after: duplicateValues }),
    ).toThrowError('invalid input');
  });

  it('rejects malformed inputs, empty separators, empty domains, and duplicate ids', () => {
    const before = snapshot('1', []);

    expect(() =>
      compareLogConsumerDelimiterConflicts({
        before,
        after: snapshot('2', [contract({ separator: '', fields: [{ id: 'a', values: ['x'] }] })]),
      }),
    ).toThrowError('invalid input');

    expect(() =>
      compareLogConsumerDelimiterConflicts({
        before,
        after: snapshot('2', [contract({ fields: [] })]),
      }),
    ).toThrowError('invalid input');

    expect(() =>
      compareLogConsumerDelimiterConflicts({
        before,
        after: snapshot('2', [contract({ fields: [{ id: 'a', values: [] }] })]),
      }),
    ).toThrowError('invalid input');

    expect(() =>
      compareLogConsumerDelimiterConflicts({
        before,
        after: snapshot('2', [
          contract({ id: 'same', fields: [{ id: 'a', values: ['x'] }] }),
          contract({ id: 'same', fields: [{ id: 'a', values: ['y'] }] }),
        ]),
      }),
    ).toThrowError('invalid input');

    expect(() =>
      compareLogConsumerDelimiterConflicts({
        before,
        after: snapshot('2', [
          contract({
            encoding: 'base64' as LogConsumerCompositeKeyContract['encoding'],
            fields: [{ id: 'a', values: ['x'] }],
          }),
        ]),
      }),
    ).toThrowError('invalid input');
  });
});
