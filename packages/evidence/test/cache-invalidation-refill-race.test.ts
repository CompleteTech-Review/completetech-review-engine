import { describe, expect, it } from 'vitest';
import {
  CACHE_INVALIDATION_REFILL_RACE_VERSION,
  reviewCacheInvalidationRefillRace,
  type CacheFillPolicyMode,
} from '../src/cache-invalidation-refill-race.js';

const policy = (
  cache: string,
  partition: string,
  mode: CacheFillPolicyMode,
  file = 'cache.yaml',
  line = 5,
) => ({
  cache,
  partition,
  mode,
  source: { file, line },
});

const readMiss = (
  cache: string,
  partition: string,
  key: string,
  fillId: string,
  ordering: { sequence?: number; timestampMs?: number },
  file = 'trace.yaml',
  line = 10,
) => ({
  kind: 'read-miss' as const,
  cache,
  partition,
  key,
  fillId,
  ...ordering,
  source: { file, line },
});

const originRead = (
  cache: string,
  partition: string,
  key: string,
  fillId: string,
  version: number,
  ordering: { sequence?: number; timestampMs?: number },
  file = 'trace.yaml',
  line = 20,
) => ({
  kind: 'origin-read' as const,
  cache,
  partition,
  key,
  fillId,
  version,
  ...ordering,
  source: { file, line },
});

const writeCommit = (
  cache: string,
  partition: string,
  key: string,
  version: number,
  ordering: { sequence?: number; timestampMs?: number },
  file = 'db.yaml',
  line = 30,
) => ({
  kind: 'write-commit' as const,
  cache,
  partition,
  key,
  version,
  ...ordering,
  source: { file, line },
});

const invalidation = (
  cache: string,
  partition: string,
  key: string,
  ordering: { sequence?: number; timestampMs?: number },
  version?: number,
  file = 'inv.yaml',
  line = 40,
) => ({
  kind: 'invalidation' as const,
  cache,
  partition,
  key,
  ...(version === undefined ? {} : { version }),
  ...ordering,
  source: { file, line },
});

const fill = (
  cache: string,
  partition: string,
  key: string,
  fillId: string,
  version: number,
  ordering: { sequence?: number; timestampMs?: number },
  file = 'trace.yaml',
  line = 50,
) => ({
  kind: 'fill' as const,
  cache,
  partition,
  key,
  fillId,
  version,
  ...ordering,
  source: { file, line },
});

describe('offline cache invalidation refill race review', () => {
  it('reports potential stale refill when ordering is established and policy allows stale fills', () => {
    const result = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 2 }),
        writeCommit('sessions', 'us-east', 'user:42', 2, { sequence: 3 }),
        invalidation('sessions', 'us-east', 'user:42', { sequence: 4 }, 2),
        fill('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 5 }),
      ],
    });

    expect(result.version).toBe(CACHE_INVALIDATION_REFILL_RACE_VERSION);
    expect(result.observations).toEqual([
      {
        code: 'potential-stale-refill',
        cache: 'sessions',
        partition: 'us-east',
        key: 'user:42',
        fillId: 'f1',
        fillVersion: 1,
        newerWriteVersion: 2,
        policyMode: 'allow-stale',
        evidenceGaps: [],
        sources: [
          { role: 'policy', file: 'cache.yaml', line: 5 },
          { role: 'write-commit', file: 'db.yaml', line: 30 },
          { role: 'invalidation', file: 'inv.yaml', line: 40 },
          { role: 'read-miss', file: 'trace.yaml', line: 10 },
          { role: 'origin-read', file: 'trace.yaml', line: 20 },
          { role: 'fill', file: 'trace.yaml', line: 50 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes guarded rejection, missing policy, and unknown policy', () => {
    const events = [
      readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
      originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 2 }),
      writeCommit('sessions', 'us-east', 'user:42', 2, { sequence: 3 }),
      invalidation('sessions', 'us-east', 'user:42', { sequence: 4 }, 2),
      fill('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 5 }),
    ];

    const guarded = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'version-guarded')],
      events,
    });
    expect(guarded.observations[0]).toMatchObject({
      code: 'guarded-rejection',
      fillVersion: 1,
      newerWriteVersion: 2,
      policyMode: 'version-guarded',
      evidenceGaps: [],
      evidenceLevel: 'model_inferred',
    });

    const missing = reviewCacheInvalidationRefillRace({ policies: [], events });
    expect(missing.observations[0]).toMatchObject({
      code: 'missing-policy',
      fillVersion: 1,
      newerWriteVersion: 2,
      evidenceGaps: ['fill-policy-missing'],
      evidenceLevel: 'model_inferred',
    });
    expect(missing.observations[0]?.policyMode).toBeUndefined();

    const unknown = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'unknown')],
      events,
    });
    expect(unknown.observations[0]).toMatchObject({
      code: 'policy-unknown',
      policyMode: 'unknown',
      evidenceGaps: ['fill-policy-unknown'],
      evidenceLevel: 'model_inferred',
    });
  });

  it('distinguishes different partitions on the same cache and key', () => {
    const result = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 2 }),
        writeCommit('sessions', 'eu-west', 'user:42', 2, { sequence: 3 }),
        invalidation('sessions', 'eu-west', 'user:42', { sequence: 4 }, 2),
        fill('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 5 }),
      ],
    });

    expect(result.observations[0]).toMatchObject({
      code: 'different-partitions',
      cache: 'sessions',
      partition: 'us-east',
      key: 'user:42',
      fillId: 'f1',
      evidenceGaps: ['cross-partition-write-or-invalidation'],
      evidenceLevel: 'model_inferred',
    });
    expect(result.observations[0]?.sources.map((s) => s.role)).toContain('invalidation');
    expect(result.observations[0]?.sources.map((s) => s.role)).toContain('write-commit');
  });

  it('reports tied events when timestamps match without distinct sequence evidence', () => {
    const equalTimestamp = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', { timestampMs: 100 }),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, { timestampMs: 200 }),
        writeCommit('sessions', 'us-east', 'user:42', 2, { timestampMs: 300 }),
        invalidation('sessions', 'us-east', 'user:42', { timestampMs: 400 }, 2),
        fill('sessions', 'us-east', 'user:42', 'f1', 1, { timestampMs: 400 }),
      ],
    });
    expect(equalTimestamp.observations[0]).toMatchObject({
      code: 'tied-events',
      evidenceGaps: ['event-order-indeterminate'],
      evidenceLevel: 'model_inferred',
    });

    const equalSequence = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 2 }),
        writeCommit('sessions', 'us-east', 'user:42', 2, { sequence: 3 }),
        invalidation('sessions', 'us-east', 'user:42', { sequence: 4 }, 2),
        fill('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 4 }),
      ],
    });
    expect(equalSequence.observations[0]?.code).toBe('tied-events');

    const missingOrder = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', {}),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, {}),
        writeCommit('sessions', 'us-east', 'user:42', 2, {}),
        invalidation('sessions', 'us-east', 'user:42', {}, 2),
        fill('sessions', 'us-east', 'user:42', 'f1', 1, {}),
      ],
    });
    expect(missingOrder.observations[0]).toMatchObject({
      code: 'tied-events',
      evidenceGaps: ['fill-lifecycle-order-indeterminate'],
    });
  });

  it('evaluates several overlapping fills independently on the same cache and key', () => {
    const result = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
        readMiss('sessions', 'us-east', 'user:42', 'f2', { sequence: 2 }),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 3 }),
        writeCommit('sessions', 'us-east', 'user:42', 2, { sequence: 4 }),
        invalidation('sessions', 'us-east', 'user:42', { sequence: 5 }, 2),
        originRead('sessions', 'us-east', 'user:42', 'f2', 2, { sequence: 6 }),
        fill('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 7 }),
        fill('sessions', 'us-east', 'user:42', 'f2', 2, { sequence: 8 }),
      ],
    });

    expect(
      result.observations.map(({ fillId, code, fillVersion, newerWriteVersion }) => ({
        fillId,
        code,
        fillVersion,
        newerWriteVersion,
      })),
    ).toEqual([
      { fillId: 'f1', code: 'potential-stale-refill', fillVersion: 1, newerWriteVersion: 2 },
      { fillId: 'f2', code: 'version-equal', fillVersion: 2, newerWriteVersion: undefined },
    ]);
  });

  it('handles a second invalidation both before and after the delayed fill', () => {
    const twoBeforeFill = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 2 }),
        writeCommit('sessions', 'us-east', 'user:42', 2, { sequence: 3 }, 'db.yaml', 10),
        invalidation('sessions', 'us-east', 'user:42', { sequence: 4 }, 2, 'inv.yaml', 11),
        writeCommit('sessions', 'us-east', 'user:42', 3, { sequence: 5 }, 'db.yaml', 20),
        invalidation('sessions', 'us-east', 'user:42', { sequence: 6 }, 3, 'inv.yaml', 21),
        fill('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 7 }),
      ],
    });
    expect(twoBeforeFill.observations[0]).toMatchObject({
      code: 'potential-stale-refill',
      fillVersion: 1,
      newerWriteVersion: 3,
      evidenceLevel: 'model_inferred',
    });

    const secondAfterFill = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 2 }),
        writeCommit('sessions', 'us-east', 'user:42', 2, { sequence: 3 }, 'db.yaml', 10),
        invalidation('sessions', 'us-east', 'user:42', { sequence: 4 }, 2, 'inv.yaml', 11),
        fill('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 5 }),
        invalidation('sessions', 'us-east', 'user:42', { sequence: 6 }, 2, 'inv.yaml', 21),
      ],
    });
    expect(secondAfterFill.observations[0]).toMatchObject({
      code: 'potential-stale-refill',
      fillVersion: 1,
      newerWriteVersion: 2,
      evidenceLevel: 'model_inferred',
    });
  });

  it('ignores unrelated keys and reports ordered-safe fills when fill completes before invalidation', () => {
    const result = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:1', 'f1', { sequence: 1 }),
        originRead('sessions', 'us-east', 'user:1', 'f1', 1, { sequence: 2 }),
        fill('sessions', 'us-east', 'user:1', 'f1', 1, { sequence: 3 }),
        writeCommit('sessions', 'us-east', 'user:1', 2, { sequence: 4 }),
        invalidation('sessions', 'us-east', 'user:1', { sequence: 5 }, 2),
        // Unrelated key has a write and invalidation that must not affect user:1
        writeCommit('sessions', 'us-east', 'user:99', 9, { sequence: 2 }),
        invalidation('sessions', 'us-east', 'user:99', { sequence: 3 }, 9),
      ],
    });

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'ordered-safe',
      key: 'user:1',
      fillId: 'f1',
      evidenceLevel: 'model_inferred',
    });
  });

  it('produces identical output for reordered records', () => {
    const ordered = [
      readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
      originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 2 }),
      writeCommit('sessions', 'us-east', 'user:42', 2, { sequence: 3 }),
      invalidation('sessions', 'us-east', 'user:42', { sequence: 4 }, 2),
      fill('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 5 }),
    ];
    const reversed = [...ordered].reverse();

    const a = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: ordered,
    });
    const b = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: reversed,
    });

    expect(b).toEqual(a);
  });

  it('reports incomplete traces for missing fill lifecycle steps or missing write/invalidation', () => {
    const missingFill = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 2 }),
      ],
    });
    expect(missingFill.observations[0]).toMatchObject({
      code: 'incomplete-trace',
      evidenceGaps: ['missing-fill'],
      evidenceLevel: 'model_inferred',
    });

    const missingWriteAndInv = reviewCacheInvalidationRefillRace({
      policies: [policy('sessions', 'us-east', 'allow-stale')],
      events: [
        readMiss('sessions', 'us-east', 'user:42', 'f1', { sequence: 1 }),
        originRead('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 2 }),
        fill('sessions', 'us-east', 'user:42', 'f1', 1, { sequence: 3 }),
      ],
    });
    expect(missingWriteAndInv.observations[0]).toMatchObject({
      code: 'incomplete-trace',
      evidenceGaps: ['missing-invalidation', 'missing-write-commit'],
      evidenceLevel: 'model_inferred',
    });
  });

  it('rejects invalid input with a constant error without leaking raw values', () => {
    const secretFile = 'secret-cache-trace.yaml';
    const cases = [
      () => reviewCacheInvalidationRefillRace({ policies: [], events: [], extra: true }),
      () =>
        reviewCacheInvalidationRefillRace({
          policies: [
            policy('sessions', 'us-east', 'allow-stale', secretFile),
            policy('sessions', 'us-east', 'version-guarded', secretFile),
          ],
          events: [],
        }),
      () =>
        reviewCacheInvalidationRefillRace({
          policies: [],
          events: [
            originRead('sessions', 'us-east', 'secret-key', 'f1', 1, { sequence: 1 }, secretFile),
            fill('sessions', 'us-east', 'secret-key', 'f1', 2, { sequence: 2 }, secretFile),
          ],
        }),
      () =>
        reviewCacheInvalidationRefillRace({
          policies: [],
          events: [readMiss('bad cache', 'us-east', 'user:1', 'f1', { sequence: 1 }, secretFile)],
        }),
    ];

    for (const invoke of cases) {
      let error: unknown;
      try {
        invoke();
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(
        'invalid normalized cache invalidation refill race input',
      );
      expect((error as Error).message).not.toContain(secretFile);
      expect((error as Error).message).not.toContain('secret-key');
    }
  });
});
