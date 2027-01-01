import { describe, expect, it } from 'vitest';
import { reviewQueueBacklogByteFit } from '../src/queue-backlog-byte-fit.js';

const sha = 'b'.repeat(40);
const queue = (scope = 'billing', name = 'jobs') => ({ scope, name });
const cohort = (
  id: string,
  messageCount: number,
  bytesPerMessage: unknown,
  overrides: Record<string, unknown> = {},
) => ({
  id,
  location: { file: `cohorts/${id}.yaml`, line: 10 },
  messageCount,
  bytesPerMessage,
  representation: 'json',
  overhead: { kind: 'known', value: 0, unit: 'bytes' },
  ...overrides,
});
const snapshot = (
  revision: string,
  capacity: unknown,
  cohorts: readonly unknown[],
  overrides: Record<string, unknown> = {},
) => ({
  queue: queue(),
  revision,
  location: { file: 'queue.yaml', line: 4 },
  capacity,
  representation: 'json',
  cohortCoverage: 'complete',
  cohorts,
  ...overrides,
});
const review = (before: unknown, after: unknown, headSha = sha) =>
  reviewQueueBacklogByteFit({ headSha, before, after });

describe('bounded queue backlog byte fit review', () => {
  it('reports a new excess when multiple cohorts jointly exceed capacity', () => {
    const before = snapshot('r1', { value: 1000, unit: 'bytes' }, [
      cohort('a', 4, { value: 100, unit: 'bytes' }),
      cohort('b', 5, { value: 100, unit: 'bytes' }),
    ]);
    const after = snapshot('r2', { value: 1000, unit: 'bytes' }, [
      cohort('a', 6, { value: 100, unit: 'bytes' }),
      cohort('b', 5, { value: 100, unit: 'bytes' }),
    ]);
    const result = review(before, after);
    expect(result).toMatchObject({
      status: 'new-excess',
      evidenceLevel: 'model_inferred',
      headSha: sha,
      queue: queue(),
      representation: 'json',
      newExcessBytes: '100',
      before: {
        revision: 'r1',
        file: 'queue.yaml',
        line: 4,
        status: 'resolved',
        totalBytes: '900',
        capacityBytes: '1000',
        excessBytes: '0',
        exceeds: false,
      },
      after: {
        revision: 'r2',
        file: 'queue.yaml',
        line: 4,
        status: 'resolved',
        totalBytes: '1100',
        capacityBytes: '1000',
        excessBytes: '100',
        exceeds: true,
      },
    });
  });

  it('treats exact equality with capacity as within capacity', () => {
    const before = snapshot('r1', { value: 1000, unit: 'bytes' }, [
      cohort('a', 4, { value: 200, unit: 'bytes' }),
    ]);
    const after = snapshot('r2', { value: 1000, unit: 'bytes' }, [
      cohort(
        'a',
        4,
        { value: 200, unit: 'bytes' },
        {
          overhead: { kind: 'known', value: 50, unit: 'bytes' },
        },
      ),
    ]);
    const result = review(before, after);
    expect(result.status).toBe('within-capacity');
    expect(result.newExcessBytes).toBe('0');
    expect(result.after).toMatchObject({
      totalBytes: '1000',
      capacityBytes: '1000',
      excessBytes: '0',
      exceeds: false,
    });
  });

  it('reports a new excess caused by capacity shrinkage', () => {
    const cohorts = [
      cohort('a', 2, { value: 300, unit: 'bytes' }),
      cohort('b', 1, { value: 200, unit: 'bytes' }),
    ];
    const before = snapshot('r1', { value: 1024, unit: 'bytes' }, cohorts);
    const after = snapshot('r2', { value: 600, unit: 'bytes' }, cohorts);
    const result = review(before, after);
    expect(result.status).toBe('new-excess');
    expect(result.newExcessBytes).toBe('200');
    expect(result.before).toMatchObject({
      totalBytes: '800',
      capacityBytes: '1024',
      exceeds: false,
    });
    expect(result.after).toMatchObject({ totalBytes: '800', capacityBytes: '600', exceeds: true });
  });

  it('distinguishes pre-existing excess from new excess', () => {
    const before = snapshot('r1', { value: 500, unit: 'bytes' }, [
      cohort('a', 6, { value: 100, unit: 'bytes' }),
    ]);
    const after = snapshot('r2', { value: 500, unit: 'bytes' }, [
      cohort('a', 7, { value: 100, unit: 'bytes' }),
    ]);
    const result = review(before, after);
    expect(result.status).toBe('pre-existing-excess');
    expect(result.newExcessBytes).toBe('0');
    expect(result.excessDeltaBytes).toBe('100');
    expect(result.before).toMatchObject({ excessBytes: '100', exceeds: true });
    expect(result.after).toMatchObject({ excessBytes: '200', exceeds: true });
  });

  it('converts mixed byte units and computes exact large products without overflow', () => {
    const before = snapshot('r1', { value: 2, unit: 'KiB' }, [
      cohort('small', 1, { value: 1, unit: 'KiB' }),
      cohort('bytes', 1024, { value: 1, unit: 'bytes' }),
    ]);
    const after = snapshot('r2', { value: 2, unit: 'KiB' }, [
      cohort('small', 1, { value: 1, unit: 'KiB' }),
      cohort(
        'bytes',
        1024,
        { value: 1, unit: 'bytes' },
        {
          overhead: { kind: 'known', value: 1, unit: 'bytes' },
        },
      ),
    ]);
    const unitResult = review(before, after);
    expect(unitResult.status).toBe('new-excess');
    expect(unitResult.newExcessBytes).toBe('1024');

    const count = Number.MAX_SAFE_INTEGER;
    const oneGiB = 1024n ** 3n;
    const expectedTotal = BigInt(count) * (oneGiB + 64n);
    const largeBefore = snapshot('r1', { value: 1, unit: 'GiB' }, []);
    const largeAfter = snapshot('r2', { value: 1, unit: 'GiB' }, [
      cohort(
        'huge',
        count,
        { value: 1, unit: 'GiB' },
        {
          overhead: { kind: 'known', value: 64, unit: 'bytes' },
        },
      ),
    ]);
    const largeResult = review(largeBefore, largeAfter);
    expect(largeResult.status).toBe('new-excess');
    expect(largeResult.after.status).toBe('resolved');
    if (largeResult.after.status === 'resolved') {
      expect(largeResult.after.totalBytes).toBe(expectedTotal.toString());
      expect(largeResult.after.excessBytes).toBe((expectedTotal - oneGiB).toString());
    }
    expect(() => JSON.stringify(largeResult)).not.toThrow();
  });

  it('keeps missing cohort coverage, mixed representations and unknown overhead inconclusive', () => {
    const completeBefore = snapshot('r1', { value: 1000, unit: 'bytes' }, [
      cohort('a', 2, { value: 100, unit: 'bytes' }),
    ]);

    const missingCoverage = review(
      completeBefore,
      snapshot(
        'r2',
        { value: 1000, unit: 'bytes' },
        [cohort('a', 2, { value: 100, unit: 'bytes' })],
        {
          cohortCoverage: 'partial',
        },
      ),
    );
    expect(missingCoverage).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      reasons: ['missing-cohort-coverage'],
    });

    const mixedCohortRep = review(
      completeBefore,
      snapshot('r2', { value: 1000, unit: 'bytes' }, [
        cohort('a', 2, { value: 100, unit: 'bytes' }, { representation: 'protobuf' }),
      ]),
    );
    expect(mixedCohortRep).toMatchObject({
      status: 'inconclusive',
      reasons: ['mixed-representation'],
    });

    const mixedBeforeAfterRep = review(
      completeBefore,
      snapshot(
        'r2',
        { value: 1000, unit: 'bytes' },
        [cohort('a', 2, { value: 100, unit: 'bytes' }, { representation: 'avro' })],
        { representation: 'avro' },
      ),
    );
    expect(mixedBeforeAfterRep).toMatchObject({
      status: 'inconclusive',
      reasons: ['mixed-representation'],
    });

    const unknownOverhead = review(
      completeBefore,
      snapshot('r2', { value: 1000, unit: 'bytes' }, [
        cohort('a', 2, { value: 100, unit: 'bytes' }, { overhead: { kind: 'unknown' } }),
      ]),
    );
    expect(unknownOverhead).toMatchObject({
      status: 'inconclusive',
      reasons: ['unknown-overhead'],
    });

    const unknownCapacity = review(
      completeBefore,
      snapshot('r2', { kind: 'unknown' }, [cohort('a', 2, { value: 100, unit: 'bytes' })]),
    );
    expect(unknownCapacity).toMatchObject({
      status: 'inconclusive',
      reasons: ['unknown-capacity'],
    });

    const unknownBytes = review(
      completeBefore,
      snapshot('r2', { value: 1000, unit: 'bytes' }, [cohort('a', 2, { kind: 'unknown' })]),
    );
    expect(unknownBytes).toMatchObject({
      status: 'inconclusive',
      reasons: ['unknown-setting'],
    });
  });

  it('rejects duplicate cohorts, mismatched queue identity, and maximum payload fields', () => {
    const validBefore = snapshot('r1', { value: 1000, unit: 'bytes' }, [
      cohort('a', 1, { value: 100, unit: 'bytes' }),
    ]);

    expect(() =>
      review(
        validBefore,
        snapshot('r2', { value: 1000, unit: 'bytes' }, [
          cohort('a', 1, { value: 100, unit: 'bytes' }),
          cohort('a', 2, { value: 50, unit: 'bytes' }),
        ]),
      ),
    ).toThrow(/duplicate cohort/i);

    expect(() =>
      review(
        validBefore,
        snapshot('r2', { value: 1000, unit: 'bytes' }, [], { queue: queue('other', 'jobs') }),
      ),
    ).toThrow(/same queue/i);

    expect(() =>
      review(
        validBefore,
        snapshot('r2', { value: 1000, unit: 'bytes' }, [
          {
            id: 'a',
            location: { file: 'cohorts/a.yaml', line: 10 },
            messageCount: 1,
            maximum: { value: 100, unit: 'bytes' },
            representation: 'json',
            overhead: { kind: 'known', value: 0, unit: 'bytes' },
          },
        ]),
      ),
    ).toThrow(/Invalid queue backlog byte fit input/i);

    expect(() =>
      review(
        validBefore,
        snapshot('r2', { value: 1000, unit: 'bytes' }, [
          cohort(
            'a',
            1,
            { value: 100, unit: 'bytes' },
            {
              maxPayloadSize: { value: 256, unit: 'KiB' },
            },
          ),
        ]),
      ),
    ).toThrow(/Invalid queue backlog byte fit input/i);
  });

  it('rejects inherited and unsupported units and enforces input bounds', () => {
    const validBefore = snapshot('r1', { value: 1000, unit: 'bytes' }, []);
    for (const unit of [
      'toString',
      'constructor',
      'valueOf',
      'hasOwnProperty',
      '__proto__',
      'KB',
    ]) {
      const invalid = { value: 10, unit };
      expect(() => review(validBefore, snapshot('r2', invalid, []))).toThrow(/explicit byte unit/);
      expect(() =>
        review(
          validBefore,
          snapshot('r2', { value: 1000, unit: 'bytes' }, [cohort('a', 1, invalid)]),
        ),
      ).toThrow(/explicit byte unit/);
      expect(() =>
        review(
          validBefore,
          snapshot('r2', { value: 1000, unit: 'bytes' }, [
            cohort(
              'a',
              1,
              { value: 10, unit: 'bytes' },
              { overhead: { kind: 'known', ...invalid } },
            ),
          ]),
        ),
      ).toThrow(/explicit byte unit/);
    }

    expect(() => review(validBefore, validBefore, 'not-a-sha')).toThrow(/headSha/i);
    expect(() =>
      review(
        validBefore,
        snapshot('r2', { value: 1000, unit: 'bytes' }, [
          cohort('a', -1, { value: 10, unit: 'bytes' }),
        ]),
      ),
    ).toThrow(/messageCount/i);

    const tooMany = Array.from({ length: 1001 }, (_, i) =>
      cohort(`c${i}`, 1, { value: 1, unit: 'bytes' }),
    );
    expect(() =>
      review(validBefore, snapshot('r2', { value: 1000, unit: 'bytes' }, tooMany)),
    ).toThrow(/1000/);
  });

  it('produces identical results independent of cohort input order', () => {
    const a = review(
      snapshot('r1', { value: 500, unit: 'bytes' }, [
        cohort('z', 2, { value: 100, unit: 'bytes' }),
        cohort('a', 2, { value: 100, unit: 'bytes' }),
      ]),
      snapshot('r2', { value: 500, unit: 'bytes' }, [
        cohort('m', 3, { value: 100, unit: 'bytes' }),
        cohort('b', 3, { value: 100, unit: 'bytes' }),
      ]),
    );
    const b = review(
      snapshot('r1', { value: 500, unit: 'bytes' }, [
        cohort('a', 2, { value: 100, unit: 'bytes' }),
        cohort('z', 2, { value: 100, unit: 'bytes' }),
      ]),
      snapshot('r2', { value: 500, unit: 'bytes' }, [
        cohort('b', 3, { value: 100, unit: 'bytes' }),
        cohort('m', 3, { value: 100, unit: 'bytes' }),
      ]),
    );
    expect(a).toEqual(b);
  });
});
