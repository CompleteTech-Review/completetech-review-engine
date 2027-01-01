import { describe, expect, it } from 'vitest';
import { compareRetryWindowAmplification } from '../src/retry-window-amplification.js';

const schedule = (rows: [string, number[]][], jitter: 'known' | 'unknown' = 'known') => ({
  jitter,
  operations: rows.map(([operationId, retryOffsetsMs]) => ({ operationId, retryOffsetsMs })),
});
const compare = (
  before: ReturnType<typeof schedule>,
  after: ReturnType<typeof schedule>,
  windowMs = 10,
) => compareRetryWindowAmplification({ before, after, windowMs });

describe('retry window amplification', () => {
  it('finds a clustered increase although total retries and overall duration are unchanged', () => {
    const result = compare(
      schedule([
        ['a', [0, 30]],
        ['b', [10, 20]],
      ]),
      schedule([
        ['a', [0, 30]],
        ['b', [1, 20]],
      ]),
    );
    expect(result).toMatchObject({ status: 'increased', beforePeak: 1, afterPeak: 2 });
    expect(result.afterWitness).toEqual({ startMs: 0, retryStarts: 2, operationIds: ['a', 'b'] });
  });

  it('counts equal timestamps and excludes starts exactly at the half-open window end', () => {
    const result = compare(
      schedule([
        ['a', [0]],
        ['b', [10]],
      ]),
      schedule([
        ['a', [5]],
        ['b', [5]],
      ]),
      10,
    );
    expect(result).toMatchObject({ beforePeak: 1, afterPeak: 2, status: 'increased' });
    expect(result.afterWitness?.startMs).toBe(5);
  });

  it('uses the earliest peak window and compares isolated, reduced and unchanged schedules', () => {
    const tied = compare(
      schedule([
        ['a', [1]],
        ['b', [21]],
      ]),
      schedule([
        ['a', [1, 2]],
        ['b', [21, 22]],
      ]),
    );
    expect(tied.afterWitness).toEqual({ startMs: 1, retryStarts: 2, operationIds: ['a', 'a'] });
    expect(
      compare(
        schedule([
          ['a', []],
          ['b', []],
        ]),
        schedule([
          ['a', [3]],
          ['b', []],
        ]),
      ).status,
    ).toBe('increased');
    expect(
      compare(
        schedule([
          ['a', [0, 1]],
          ['b', [2]],
        ]),
        schedule([
          ['a', [0]],
          ['b', [2]],
        ]),
      ).status,
    ).toBe('reduced');
    expect(compare(schedule([['a', [0]]]), schedule([['a', [4]]])).status).toBe('unchanged');
  });

  it('returns unknown when either schedule has unknown jitter', () => {
    expect(compare(schedule([['a', [0]]]), schedule([['a', [0]]], 'unknown')).reason).toBe(
      'unknown-jitter',
    );
    expect(compare(schedule([['a', [0]]]), schedule([['a', [0]]], 'unknown'))).toMatchObject({
      status: 'unknown',
      beforePeak: null,
      afterPeak: null,
    });
  });

  it('rejects invalid offsets, unsafe durations, duplicate identities and mismatched operation sets', () => {
    expect(() => compare(schedule([['a', [-1]]]), schedule([['a', []]]))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(schedule([['a', [Number.MAX_SAFE_INTEGER + 1]]]), schedule([['a', []]])),
    ).toThrow('invalid normalized input');
    expect(() => compare(schedule([['a', [2, 1]]]), schedule([['a', []]]))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(
        schedule([
          ['a', []],
          ['a', []],
        ]),
        schedule([['a', []]]),
      ),
    ).toThrow('invalid normalized input');
    expect(() => compare(schedule([['a', []]]), schedule([['b', []]]))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(schedule([['a', []]]), schedule([['a', []]]), Number.MAX_SAFE_INTEGER + 1),
    ).toThrow('invalid normalized input');
    expect(() => compare(schedule([['a', []]]), schedule([['a', []]]), 0)).toThrow(
      'invalid normalized input',
    );
  });

  it('is deterministic, does not mutate inputs and carries the static evidence ceiling', () => {
    const before = schedule([
      ['b', [8]],
      ['a', [1]],
    ]);
    const after = schedule([
      ['a', [1, 2]],
      ['b', [8]],
    ]);
    const snapshot = structuredClone({ before, after });
    const result = compare(before, after);
    expect(compare(before, after)).toEqual(result);
    expect({ before, after }).toEqual(snapshot);
    expect(result.evidenceLevel).toBe('static_tool');
  });
});
