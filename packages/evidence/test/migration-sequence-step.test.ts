import { describe, expect, it } from 'vitest';
import {
  compareMigrationSequenceSteps,
  type MigrationSequenceStepsInput,
  type SequenceDefinition,
  type SequenceIdentity,
} from '../src/migration-sequence-step.js';

const seq = (
  schema: string,
  name: string,
  value: string,
  extra?: { start?: string; minValue?: string; maxValue?: string },
): SequenceDefinition => ({
  schema,
  name,
  increment: { kind: 'integer', value },
  ...extra,
});

const unknownSeq = (schema: string, name: string): SequenceDefinition => ({
  schema,
  name,
  increment: { kind: 'unknown' },
});

const source = { path: 'migrations/020_sequences.sql', line: 12 };

const input = (
  before: readonly SequenceDefinition[],
  after: readonly SequenceDefinition[],
  renames: readonly { from: SequenceIdentity; to: SequenceIdentity }[] = [],
  sources = [source],
): MigrationSequenceStepsInput => ({
  before: { complete: true, sequences: before },
  after: { complete: true, sequences: after },
  renames,
  sources,
});

describe('migration sequence step comparison', () => {
  it('flags sign reversal separately from magnitude change', () => {
    const reversal = compareMigrationSequenceSteps(
      input([seq('app', 'order_seq', '1')], [seq('app', 'order_seq', '-1')]),
    );
    expect(reversal.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(reversal.inconclusive).toEqual([]);
    expect(reversal.diagnostics).toEqual([
      {
        code: 'sequence-increment-sign-reversal',
        sequence: { schema: 'app', name: 'order_seq' },
        before: { increment: '1', magnitude: '1', direction: 'ascending' },
        after: { increment: '-1', magnitude: '1', direction: 'descending' },
        sources: [source],
      },
    ]);

    const magnitude = compareMigrationSequenceSteps(
      input([seq('app', 'order_seq', '1')], [seq('app', 'order_seq', '10')]),
    );
    expect(magnitude.inconclusive).toEqual([]);
    expect(magnitude.diagnostics).toEqual([
      {
        code: 'sequence-increment-magnitude-change',
        sequence: { schema: 'app', name: 'order_seq' },
        before: { increment: '1', magnitude: '1', direction: 'ascending' },
        after: { increment: '10', magnitude: '10', direction: 'ascending' },
        sources: [source],
      },
    ]);
  });

  it('preserves both observations when sign and magnitude both change', () => {
    const result = compareMigrationSequenceSteps(
      input([seq('app', 'invoice_seq', '5')], [seq('app', 'invoice_seq', '-25')]),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-increment-sign-reversal',
        sequence: { schema: 'app', name: 'invoice_seq' },
        before: { increment: '5', magnitude: '5', direction: 'ascending' },
        after: { increment: '-25', magnitude: '25', direction: 'descending' },
        sources: [source],
      },
      {
        code: 'sequence-increment-magnitude-change',
        sequence: { schema: 'app', name: 'invoice_seq' },
        before: { increment: '5', magnitude: '5', direction: 'ascending' },
        after: { increment: '-25', magnitude: '25', direction: 'descending' },
        sources: [source],
      },
    ]);
  });

  it('uses exact arithmetic for values outside JavaScript safe integer range', () => {
    const largeBefore = '9007199254740993';
    const largeAfter = '-9007199254740995';
    const result = compareMigrationSequenceSteps(
      input([seq('app', 'big_seq', largeBefore)], [seq('app', 'big_seq', largeAfter)]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-increment-sign-reversal',
        sequence: { schema: 'app', name: 'big_seq' },
        before: { increment: largeBefore, magnitude: largeBefore, direction: 'ascending' },
        after: { increment: largeAfter, magnitude: '9007199254740995', direction: 'descending' },
        sources: [source],
      },
      {
        code: 'sequence-increment-magnitude-change',
        sequence: { schema: 'app', name: 'big_seq' },
        before: { increment: largeBefore, magnitude: largeBefore, direction: 'ascending' },
        after: { increment: largeAfter, magnitude: '9007199254740995', direction: 'descending' },
        sources: [source],
      },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).toContain('"9007199254740993"');
    expect(serialized).toContain('"-9007199254740995"');

    // Equal large values differing from adjacent safe integers remain quiet.
    const unchanged = compareMigrationSequenceSteps(
      input(
        [seq('app', 'big_seq', '9007199254740993')],
        [seq('app', 'big_seq', '9007199254740993')],
      ),
    );
    expect(unchanged.diagnostics).toEqual([]);
    expect(unchanged.inconclusive).toEqual([]);
  });

  it('handles identical names in different schemas independently', () => {
    const result = compareMigrationSequenceSteps(
      input(
        [seq('app', 'id_seq', '1'), seq('billing', 'id_seq', '1')],
        [seq('app', 'id_seq', '1'), seq('billing', 'id_seq', '-1')],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-increment-sign-reversal',
        sequence: { schema: 'billing', name: 'id_seq' },
        before: { increment: '1', magnitude: '1', direction: 'ascending' },
        after: { increment: '-1', magnitude: '1', direction: 'descending' },
        sources: [source],
      },
    ]);
  });

  it('tracks explicit one-to-one renamed sequences', () => {
    const result = compareMigrationSequenceSteps(
      input(
        [seq('app', 'legacy_seq', '2')],
        [seq('app', 'current_seq', '4')],
        [
          {
            from: { schema: 'app', name: 'legacy_seq' },
            to: { schema: 'app', name: 'current_seq' },
          },
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-increment-magnitude-change',
        sequence: { schema: 'app', name: 'legacy_seq' },
        renamedTo: { schema: 'app', name: 'current_seq' },
        before: { increment: '2', magnitude: '2', direction: 'ascending' },
        after: { increment: '4', magnitude: '4', direction: 'ascending' },
        sources: [source],
      },
    ]);
  });

  it('ignores changes limited to start or bounds when increment is unchanged', () => {
    const result = compareMigrationSequenceSteps(
      input(
        [seq('app', 'order_seq', '1', { start: '1', minValue: '1', maxValue: '1000' })],
        [
          seq('app', 'order_seq', '1', {
            start: '500',
            minValue: '0',
            maxValue: '9223372036854775807',
          }),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('produces deterministic output for reordered inputs and sources', () => {
    const first = compareMigrationSequenceSteps(
      input(
        [seq('billing', 'b_seq', '1'), seq('app', 'a_seq', '2')],
        [seq('app', 'a_seq', '-2'), seq('billing', 'b_seq', '5')],
        [],
        [
          { path: 'migrations/030.sql', line: 4 },
          { path: 'migrations/010.sql', line: 9 },
        ],
      ),
    );
    const second = compareMigrationSequenceSteps(
      input(
        [seq('app', 'a_seq', '2'), seq('billing', 'b_seq', '1')],
        [seq('billing', 'b_seq', '5'), seq('app', 'a_seq', '-2')],
        [],
        [
          { path: 'migrations/010.sql', line: 9 },
          { path: 'migrations/030.sql', line: 4 },
        ],
      ),
    );
    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => `${d.sequence.schema}.${d.sequence.name}`)).toEqual([
      'app.a_seq',
      'billing.b_seq',
    ]);
    expect(first.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/010.sql', line: 9 },
      { path: 'migrations/030.sql', line: 4 },
    ]);
  });

  it('marks incomplete inventories and unknown increments inconclusive', () => {
    const unknown = compareMigrationSequenceSteps(
      input([seq('app', 'order_seq', '1')], [unknownSeq('app', 'order_seq')]),
    );
    expect(unknown.diagnostics).toEqual([]);
    expect(unknown.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'unknown-increment',
        sequence: { schema: 'app', name: 'order_seq' },
      },
    ]);

    const incomplete = compareMigrationSequenceSteps({
      ...input([seq('app', 'order_seq', '1')], []),
      after: { complete: false, sequences: [] },
    });
    expect(incomplete.diagnostics).toEqual([]);
    expect(incomplete.inconclusive).toEqual([
      { code: 'inconclusive', reason: 'incomplete-inventory' },
    ]);
  });

  it('rejects a zero increment and malformed increment strings', () => {
    expect(() =>
      compareMigrationSequenceSteps(
        input([seq('app', 'zero_seq', '0')], [seq('app', 'zero_seq', '1')]),
      ),
    ).toThrow('invalid sequence increment');
    expect(() =>
      compareMigrationSequenceSteps(
        input([seq('app', 'bad_seq', '-0')], [seq('app', 'bad_seq', '1')]),
      ),
    ).toThrow('invalid sequence increment');
    expect(() =>
      compareMigrationSequenceSteps(
        input([seq('app', 'bad_seq', '1.5')], [seq('app', 'bad_seq', '1')]),
      ),
    ).toThrow('invalid sequence increment');
    expect(() =>
      compareMigrationSequenceSteps(
        input([seq('app', 'bad_seq', '+1')], [seq('app', 'bad_seq', '1')]),
      ),
    ).toThrow('invalid sequence increment');
  });

  it('rejects duplicate and ambiguous rename identities', () => {
    const a = seq('app', 'a', '1');
    const b = seq('app', 'b', '2');
    const target = seq('app', 'target', '3');

    expect(() => compareMigrationSequenceSteps(input([a, a], [a]))).toThrow('invalid inventory');

    expect(() =>
      compareMigrationSequenceSteps(
        input(
          [a, b],
          [target],
          [
            { from: { schema: 'app', name: 'a' }, to: { schema: 'app', name: 'target' } },
            { from: { schema: 'app', name: 'b' }, to: { schema: 'app', name: 'target' } },
          ],
        ),
      ),
    ).toThrow('conflicting rename');

    expect(() =>
      compareMigrationSequenceSteps(
        input(
          [a, b],
          [b],
          [{ from: { schema: 'app', name: 'a' }, to: { schema: 'app', name: 'b' } }],
        ),
      ),
    ).toThrow('conflicting rename');

    expect(() =>
      compareMigrationSequenceSteps(
        input(
          [a],
          [target],
          [{ from: { schema: 'app', name: 'missing' }, to: { schema: 'app', name: 'target' } }],
        ),
      ),
    ).toThrow('conflicting rename');
  });

  it('enforces inventory, rename, identifier and source size limits', () => {
    const oversizedInventory = Array.from({ length: 10001 }, (_, i) => seq('app', `seq_${i}`, '1'));
    expect(() => compareMigrationSequenceSteps(input(oversizedInventory, []))).toThrow(
      'invalid inventory',
    );

    const oversizedRenames = Array.from({ length: 10001 }, (_, i) => ({
      from: { schema: 'app', name: `old_${i}` },
      to: { schema: 'app', name: `new_${i}` },
    }));
    expect(() => compareMigrationSequenceSteps(input([], [], oversizedRenames))).toThrow(
      'invalid input',
    );

    expect(() =>
      compareMigrationSequenceSteps(input([seq('app', 'x'.repeat(257), '1')], [])),
    ).toThrow('invalid identity');

    const oversizedSources = Array.from({ length: 101 }, (_, i) => ({
      path: 'migrations/001.sql',
      line: i + 1,
    }));
    expect(() => compareMigrationSequenceSteps(input([], [], [], oversizedSources))).toThrow(
      'invalid sources',
    );

    expect(() =>
      compareMigrationSequenceSteps(input([], [], [], [{ path: '../escape.sql', line: 1 }])),
    ).toThrow('invalid source');

    expect(() => compareMigrationSequenceSteps(input([], [], [], [source, source]))).toThrow(
      'invalid source',
    );
  });
});
