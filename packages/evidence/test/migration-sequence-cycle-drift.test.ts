import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationSequenceCycleDrift,
  type MigrationSequenceCycleDriftInput,
  type SequenceDefinition,
  type SequenceRename,
} from '../src/migration-sequence-cycle-drift.js';

const source = { path: 'migrations/042_sequence_cycle.sql', line: 12 };

const seq = (
  schema: string,
  sequence: string,
  cycle: SequenceDefinition['cycle'],
  bounds: Partial<Pick<SequenceDefinition, 'increment' | 'minValue' | 'maxValue'>> = {},
): SequenceDefinition => ({
  schema,
  sequence,
  cycle,
  ...bounds,
});

const makeInput = (
  before: readonly SequenceDefinition[],
  after: readonly SequenceDefinition[],
  renames: readonly SequenceRename[] = [],
  sources: readonly { path: string; line: number }[] = [source],
): MigrationSequenceCycleDriftInput => ({
  before: { complete: true, sequences: before },
  after: { complete: true, sequences: after },
  renames,
  sources,
});

describe('migration sequence cycle drift', () => {
  it('distinguishes enabling reuse from introducing exhaustion and retains increment and bounds', () => {
    const result = analyzeMigrationSequenceCycleDrift(
      makeInput(
        [
          seq('app', 'exhaust_seq', 'cycle', {
            increment: '1',
            minValue: '1',
            maxValue: '1000',
          }),
          seq('app', 'reuse_seq', 'no-cycle', {
            increment: '5',
            minValue: '10',
            maxValue: '9223372036854775807',
          }),
        ],
        [
          seq('app', 'exhaust_seq', 'no-cycle', {
            increment: '1',
            minValue: '1',
            maxValue: '1000',
          }),
          seq('app', 'reuse_seq', 'cycle', {
            increment: '5',
            minValue: '10',
            maxValue: '9223372036854775807',
          }),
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
        code: 'sequence-cycle-disabled',
        sequence: { schema: 'app', sequence: 'exhaust_seq' },
        beforeCycle: 'cycle',
        afterCycle: 'no-cycle',
        before: {
          increment: '1',
          incrementDirection: 'ascending',
          minValue: '1',
          maxValue: '1000',
        },
        after: {
          increment: '1',
          incrementDirection: 'ascending',
          minValue: '1',
          maxValue: '1000',
        },
        sources: [source],
      },
      {
        code: 'sequence-cycle-enabled',
        sequence: { schema: 'app', sequence: 'reuse_seq' },
        beforeCycle: 'no-cycle',
        afterCycle: 'cycle',
        before: {
          increment: '5',
          incrementDirection: 'ascending',
          minValue: '10',
          maxValue: '9223372036854775807',
        },
        after: {
          increment: '5',
          incrementDirection: 'ascending',
          minValue: '10',
          maxValue: '9223372036854775807',
        },
        sources: [source],
      },
    ]);
  });

  it('retains descending increment direction and negative 64-bit bounds without predicting current value', () => {
    const result = analyzeMigrationSequenceCycleDrift(
      makeInput(
        [
          seq('app', 'countdown_seq', 'no-cycle', {
            increment: '-2',
            minValue: '-9223372036854775808',
            maxValue: '-1',
          }),
        ],
        [
          seq('app', 'countdown_seq', 'cycle', {
            increment: '-10',
            minValue: '-9223372036854775808',
            maxValue: '0',
          }),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-cycle-enabled',
        sequence: { schema: 'app', sequence: 'countdown_seq' },
        beforeCycle: 'no-cycle',
        afterCycle: 'cycle',
        before: {
          increment: '-2',
          incrementDirection: 'descending',
          minValue: '-9223372036854775808',
          maxValue: '-1',
        },
        after: {
          increment: '-10',
          incrementDirection: 'descending',
          minValue: '-9223372036854775808',
          maxValue: '0',
        },
        sources: [source],
      },
    ]);
    expect(result.diagnostics[0]).not.toHaveProperty('currentValue');
    expect(result.diagnostics[0]).not.toHaveProperty('nextValue');
    expect(result.diagnostics[0]).not.toHaveProperty('collisionImminent');
  });

  it('ignores unrelated bound changes, removed sequences, and newly added sequences', () => {
    const result = analyzeMigrationSequenceCycleDrift(
      makeInput(
        [
          seq('app', 'same_cycle', 'cycle', { increment: '1', minValue: '1', maxValue: '100' }),
          seq('app', 'same_no_cycle', 'no-cycle', {
            increment: '-1',
            minValue: '-100',
            maxValue: '-1',
          }),
          seq('app', 'dropped_seq', 'cycle', { increment: '1' }),
        ],
        [
          seq('app', 'same_cycle', 'cycle', { increment: '10', minValue: '5', maxValue: '500' }),
          seq('app', 'same_no_cycle', 'no-cycle', {
            increment: '-5',
            minValue: '-500',
            maxValue: '-10',
          }),
          seq('app', 'added_seq', 'no-cycle', { increment: '1' }),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('keeps equal sequence names in different schemas distinct and case-sensitive', () => {
    const result = analyzeMigrationSequenceCycleDrift(
      makeInput(
        [
          seq('app', 'order_seq', 'no-cycle', { increment: '1' }),
          seq('billing', 'order_seq', 'cycle', { increment: '1' }),
          seq('App', 'order_seq', 'cycle', { increment: '1' }),
        ],
        [
          seq('app', 'order_seq', 'cycle', { increment: '1' }),
          seq('billing', 'order_seq', 'cycle', { increment: '1' }),
          seq('App', 'order_seq', 'no-cycle', { increment: '1' }),
        ],
      ),
    );

    expect(result.diagnostics.map((item) => [item.sequence.schema, item.code])).toEqual([
      ['App', 'sequence-cycle-disabled'],
      ['app', 'sequence-cycle-enabled'],
    ]);
  });

  it('reports missing cycle metadata on retained sequences as inconclusive', () => {
    const result = analyzeMigrationSequenceCycleDrift(
      makeInput(
        [
          seq('app', 'before_unknown', 'unknown', { minValue: '1', maxValue: '10' }),
          seq('app', 'after_unknown', 'cycle', { increment: '1' }),
          seq('app', 'both_unknown', 'unknown'),
          seq('app', 'dropped_unknown', 'unknown'),
        ],
        [
          seq('app', 'before_unknown', 'cycle', { minValue: '1', maxValue: '10' }),
          seq('app', 'after_unknown', 'unknown', { increment: '1' }),
          seq('app', 'both_unknown', 'unknown'),
          seq('app', 'added_unknown', 'unknown'),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'missing-cycle-metadata',
        sequence: { schema: 'app', sequence: 'after_unknown' },
        beforeCycle: 'cycle',
        afterCycle: 'unknown',
        before: { increment: '1', incrementDirection: 'ascending' },
        after: { increment: '1', incrementDirection: 'ascending' },
        sources: [source],
      },
      {
        code: 'inconclusive',
        reason: 'missing-cycle-metadata',
        sequence: { schema: 'app', sequence: 'before_unknown' },
        beforeCycle: 'unknown',
        afterCycle: 'cycle',
        before: { incrementDirection: 'unknown', minValue: '1', maxValue: '10' },
        after: { incrementDirection: 'unknown', minValue: '1', maxValue: '10' },
        sources: [source],
      },
      {
        code: 'inconclusive',
        reason: 'missing-cycle-metadata',
        sequence: { schema: 'app', sequence: 'both_unknown' },
        beforeCycle: 'unknown',
        afterCycle: 'unknown',
        before: { incrementDirection: 'unknown' },
        after: { incrementDirection: 'unknown' },
        sources: [source],
      },
    ]);
  });

  it('follows explicit unambiguous sequence renames without inferring unmapped replacements', () => {
    const renamed = analyzeMigrationSequenceCycleDrift(
      makeInput(
        [
          seq('app', 'old_seq', 'cycle', { increment: '1' }),
          seq('app', 'unmapped_old', 'cycle', { increment: '1' }),
        ],
        [
          seq('app', 'new_seq', 'no-cycle', { increment: '1' }),
          seq('app', 'unmapped_new', 'no-cycle', { increment: '1' }),
        ],
        [
          {
            from: { schema: 'app', sequence: 'old_seq' },
            to: { schema: 'app', sequence: 'new_seq' },
          },
        ],
      ),
    );

    expect(renamed.diagnostics).toEqual([
      {
        code: 'sequence-cycle-disabled',
        sequence: { schema: 'app', sequence: 'old_seq' },
        renamedTo: { schema: 'app', sequence: 'new_seq' },
        beforeCycle: 'cycle',
        afterCycle: 'no-cycle',
        before: { increment: '1', incrementDirection: 'ascending' },
        after: { increment: '1', incrementDirection: 'ascending' },
        sources: [source],
      },
    ]);

    const crossSchemaRename = analyzeMigrationSequenceCycleDrift(
      makeInput(
        [seq('legacy', 'ticket_seq', 'no-cycle')],
        [seq('app', 'ticket_seq', 'cycle')],
        [
          {
            from: { schema: 'legacy', sequence: 'ticket_seq' },
            to: { schema: 'app', sequence: 'ticket_seq' },
          },
        ],
      ),
    );
    expect(crossSchemaRename.diagnostics[0]).toMatchObject({
      code: 'sequence-cycle-enabled',
      sequence: { schema: 'legacy', sequence: 'ticket_seq' },
      renamedTo: { schema: 'app', sequence: 'ticket_seq' },
    });
  });

  it('sorts diagnostics and sources deterministically without mutating inputs', () => {
    const before = [
      seq('z_schema', 'b_seq', 'cycle'),
      seq('a_schema', 'b_seq', 'no-cycle'),
      seq('a_schema', 'a_seq', 'cycle'),
    ];
    const after = [
      seq('z_schema', 'b_seq', 'no-cycle'),
      seq('a_schema', 'b_seq', 'cycle'),
      seq('a_schema', 'a_seq', 'no-cycle'),
    ];
    const sources = [
      { path: 'migrations/002.sql', line: 10 },
      { path: 'migrations/001.sql', line: 20 },
      { path: 'migrations/001.sql', line: 5 },
    ];
    const payload = makeInput(before, after, [], sources);
    const snapshot = structuredClone(payload);

    const first = analyzeMigrationSequenceCycleDrift(payload);
    const second = analyzeMigrationSequenceCycleDrift(
      makeInput([...before].reverse(), [...after].reverse(), [], [...sources].reverse()),
    );

    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => [d.sequence.schema, d.sequence.sequence])).toEqual([
      ['a_schema', 'a_seq'],
      ['a_schema', 'b_seq'],
      ['z_schema', 'b_seq'],
    ]);
    expect(first.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/001.sql', line: 5 },
      { path: 'migrations/001.sql', line: 20 },
      { path: 'migrations/002.sql', line: 10 },
    ]);
    expect(payload).toEqual(snapshot);
  });

  it('rejects duplicate definitions and conflicting or ambiguous renames', () => {
    const dup = seq('app', 'dup_seq', 'cycle');
    expect(() => analyzeMigrationSequenceCycleDrift(makeInput([dup, dup], [dup]))).toThrow(
      'duplicate sequence definition',
    );
    expect(() => analyzeMigrationSequenceCycleDrift(makeInput([dup], [dup, dup]))).toThrow(
      'duplicate sequence definition',
    );

    expect(() =>
      analyzeMigrationSequenceCycleDrift(
        makeInput(
          [seq('app', 'a', 'cycle'), seq('app', 'b', 'cycle')],
          [seq('app', 'target', 'no-cycle')],
          [
            { from: { schema: 'app', sequence: 'a' }, to: { schema: 'app', sequence: 'target' } },
            { from: { schema: 'app', sequence: 'b' }, to: { schema: 'app', sequence: 'target' } },
          ],
        ),
      ),
    ).toThrow('conflicting rename');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(
        makeInput(
          [seq('app', 'a', 'cycle'), seq('app', 'b', 'cycle')],
          [seq('app', 'b', 'no-cycle')],
          [{ from: { schema: 'app', sequence: 'a' }, to: { schema: 'app', sequence: 'b' } }],
        ),
      ),
    ).toThrow('conflicting rename');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(
        makeInput(
          [seq('app', 'a', 'cycle')],
          [seq('app', 'a', 'no-cycle')],
          [{ from: { schema: 'app', sequence: 'a' }, to: { schema: 'app', sequence: 'a' } }],
        ),
      ),
    ).toThrow('conflicting rename');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(
        makeInput(
          [seq('app', 'a', 'cycle')],
          [seq('app', 'b', 'no-cycle')],
          [{ from: { schema: 'app', sequence: 'missing' }, to: { schema: 'app', sequence: 'b' } }],
        ),
      ),
    ).toThrow('conflicting rename');
  });

  it('rejects incomplete snapshots, malformed metadata, invalid sources, and oversized inputs', () => {
    const valid = seq('app', 'ok_seq', 'cycle');

    expect(() =>
      analyzeMigrationSequenceCycleDrift({
        ...makeInput([valid], [valid]),
        before: { complete: false, sequences: [valid] },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      analyzeMigrationSequenceCycleDrift({
        ...makeInput([valid], [valid]),
        after: { complete: false, sequences: [valid] },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(
        makeInput([seq('app', 'zero_inc', 'cycle', { increment: '0' })], [valid]),
      ),
    ).toThrow('invalid sequence metadata');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(
        makeInput([seq('app', 'bad_bounds', 'cycle', { minValue: '10', maxValue: '5' })], [valid]),
      ),
    ).toThrow('invalid sequence metadata');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(
        makeInput([seq('app', 'bad_num', 'cycle', { maxValue: '12.5' })], [valid]),
      ),
    ).toThrow('invalid sequence metadata');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(
        makeInput([{ ...valid, cycle: 'maybe' as SequenceDefinition['cycle'] }], [valid]),
      ),
    ).toThrow('invalid sequence metadata');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(makeInput([seq('', 'ok_seq', 'cycle')], [valid])),
    ).toThrow('invalid identity');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(makeInput([seq('app', 'bad\nname', 'cycle')], [valid])),
    ).toThrow('invalid identity');

    expect(() => analyzeMigrationSequenceCycleDrift(makeInput([valid], [valid], [], []))).toThrow(
      'invalid sources',
    );

    expect(() =>
      analyzeMigrationSequenceCycleDrift(
        makeInput([valid], [valid], [], [{ path: '../escape.sql', line: 1 }]),
      ),
    ).toThrow('invalid source');

    expect(() =>
      analyzeMigrationSequenceCycleDrift(makeInput([valid], [valid], [], [source, source])),
    ).toThrow('invalid source');

    const tooMany = Array.from({ length: 10001 }, (_, i) => seq('app', `s_${i}`, 'cycle'));
    expect(() => analyzeMigrationSequenceCycleDrift(makeInput(tooMany, []))).toThrow(
      'invalid inventory',
    );
  });
});
