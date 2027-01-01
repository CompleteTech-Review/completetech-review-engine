import { describe, expect, it } from 'vitest';
import {
  compareMigrationSequenceCacheDrift,
  type MigrationSequenceCacheDriftInput,
  type SequenceCacheDefinition,
  type SequenceIdentity,
} from '../src/migration-sequence-cache-drift.js';

const seq = (schema: string, name: string, cacheSize?: string): SequenceCacheDefinition => ({
  schema,
  name,
  ...(cacheSize === undefined ? {} : { cacheSize }),
});

const source = { path: 'migrations/021_sequence_cache.sql', line: 8 };

const input = (
  before: readonly SequenceCacheDefinition[],
  after: readonly SequenceCacheDefinition[],
  renames: readonly { from: SequenceIdentity; to: SequenceIdentity }[] = [],
  sources = [source],
): MigrationSequenceCacheDriftInput => ({
  before: { complete: true, sequences: before },
  after: { complete: true, sequences: after },
  renames,
  sources,
});

describe('migration sequence cache drift', () => {
  it('reports an explicitly renamed sequence resize with exact held-value change', () => {
    const result = compareMigrationSequenceCacheDrift(
      input(
        [seq('app', 'legacy_seq', '2')],
        [seq('app', 'current_seq', '11')],
        [
          {
            from: { schema: 'app', name: 'legacy_seq' },
            to: { schema: 'app', name: 'current_seq' },
          },
        ],
      ),
    );
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-cache-size-increase',
        sequence: { schema: 'app', name: 'legacy_seq' },
        renamedTo: { schema: 'app', name: 'current_seq' },
        beforeCacheSize: '2',
        afterCacheSize: '11',
        cacheSizeChange: '9',
        beforeValuesPotentiallyHeldPerAllocatingSession: '2',
        afterValuesPotentiallyHeldPerAllocatingSession: '11',
        valuesPotentiallyHeldPerAllocatingSessionChange: '9',
        sources: [source],
      },
    ]);
  });

  it('matches same sequence names independently by schema and reports decreases', () => {
    const result = compareMigrationSequenceCacheDrift(
      input(
        [seq('app', 'id_seq', '10'), seq('billing', 'id_seq', '8')],
        [seq('app', 'id_seq', '10'), seq('billing', 'id_seq', '3')],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-cache-size-decrease',
        sequence: { schema: 'billing', name: 'id_seq' },
        beforeCacheSize: '8',
        afterCacheSize: '3',
        cacheSizeChange: '-5',
        beforeValuesPotentiallyHeldPerAllocatingSession: '8',
        afterValuesPotentiallyHeldPerAllocatingSession: '3',
        valuesPotentiallyHeldPerAllocatingSessionChange: '-5',
        sources: [source],
      },
    ]);
  });

  it('keeps large counts and deltas exact beyond the safe integer range', () => {
    const result = compareMigrationSequenceCacheDrift(
      input(
        [seq('app', 'large_seq', '9007199254740993')],
        [seq('app', 'large_seq', '9007199254740995')],
      ),
    );
    expect(result.diagnostics[0]).toMatchObject({
      beforeCacheSize: '9007199254740993',
      afterCacheSize: '9007199254740995',
      cacheSizeChange: '2',
      valuesPotentiallyHeldPerAllocatingSessionChange: '2',
    });
    expect(JSON.stringify(result)).toContain('9007199254740993');
  });

  it('does not infer an omitted cache size or compare incomplete evidence', () => {
    const omitted = compareMigrationSequenceCacheDrift(
      input([seq('app', 'unknown_seq')], [seq('app', 'unknown_seq', '1')]),
    );
    expect(omitted.diagnostics).toEqual([]);
    expect(omitted.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'unknown-cache-size',
        sequence: { schema: 'app', name: 'unknown_seq' },
      },
    ]);

    const incomplete = compareMigrationSequenceCacheDrift({
      ...input([seq('app', 'seq', '1')], [seq('app', 'seq', '5')]),
      after: { complete: false, sequences: [seq('app', 'seq', '5')] },
    });
    expect(incomplete.diagnostics).toEqual([]);
    expect(incomplete.inconclusive).toEqual([
      { code: 'inconclusive', reason: 'incomplete-inventory' },
    ]);
  });

  it('rejects invalid cache sizes, duplicate identities and ambiguous rename mappings', () => {
    for (const bad of ['0', '-1', '+1', '01', '1.5', '1e2', '']) {
      expect(() => compareMigrationSequenceCacheDrift(input([seq('app', 'seq', bad)], []))).toThrow(
        'invalid sequence cache size',
      );
    }
    const duplicate = seq('app', 'dup', '1');
    expect(() =>
      compareMigrationSequenceCacheDrift(input([duplicate, duplicate], [duplicate])),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationSequenceCacheDrift(
        input(
          [seq('app', 'a', '1'), seq('app', 'b', '1')],
          [seq('app', 'target', '2')],
          [
            { from: { schema: 'app', name: 'a' }, to: { schema: 'app', name: 'target' } },
            { from: { schema: 'app', name: 'b' }, to: { schema: 'app', name: 'target' } },
          ],
        ),
      ),
    ).toThrow('conflicting rename');
  });
});
