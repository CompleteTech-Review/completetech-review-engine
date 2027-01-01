import { describe, expect, it } from 'vitest';
import {
  compareMigrationSequenceSharedDefaults,
  type ColumnDefaultDependency,
  type MigrationSequenceSharedDefaultsInput,
  type PlannedColumnRemoval,
} from '../src/migration-sequence-shared-defaults.js';
import type { ColumnIdentity, MigrationSource } from '../src/migration-column-delta.js';
import type { SequenceDefinition, SequenceIdentity } from '../src/migration-sequence-ownership.js';

const col = (schema: string, table: string, column: string): ColumnIdentity => ({
  schema,
  table,
  column,
});

const seqId = (schema: string, sequence: string): SequenceIdentity => ({
  schema,
  sequence,
});

const seqDef = (
  schema: string,
  sequence: string,
  ownership: SequenceDefinition['ownership'],
): SequenceDefinition => ({
  schema,
  sequence,
  ownership,
});

const seqDefault = (
  column: ColumnIdentity,
  sequence: SequenceIdentity,
  sources?: readonly MigrationSource[],
): ColumnDefaultDependency => ({
  column,
  dependency: { state: 'sequence', sequence },
  ...(sources ? { sources } : {}),
});

const src = (path: string, line: number): MigrationSource => ({ path, line });

const remove = (
  column: ColumnIdentity,
  sources: readonly MigrationSource[],
  order?: number,
): PlannedColumnRemoval => ({
  column,
  ...(order !== undefined ? { order } : {}),
  sources,
});

const baseRef = src('migrations/010_drop_legacy.sql', 1);

describe('migration sequence shared defaults', () => {
  it('groups multiple surviving consumers under one sequence diagnostic without duplicate source paths', () => {
    const sharedSeq = seqId('public', 'shared_id_seq');
    const ownerCol = col('public', 'legacy_orders', 'id');
    const consumerA = col('public', 'active_orders', 'id');
    const consumerB = col('billing', 'invoices', 'order_seq_id');
    const sharedRef = src('migrations/010_drop_legacy.sql', 12);

    const input: MigrationSequenceSharedDefaultsInput = {
      before: {
        complete: true,
        sequences: [seqDef('public', 'shared_id_seq', { state: 'owned', owner: ownerCol })],
      },
      beforeDefaults: {
        complete: true,
        defaults: [
          seqDefault(ownerCol, sharedSeq, [baseRef]),
          seqDefault(consumerB, sharedSeq, [sharedRef, src('migrations/002_billing.sql', 7)]),
          seqDefault(consumerA, sharedSeq, [sharedRef, src('migrations/001_orders.sql', 4)]),
        ],
      },
      afterDefaults: {
        complete: true,
        defaults: [
          seqDefault(consumerB, sharedSeq, [src('migrations/002_billing.sql', 7)]),
          seqDefault(consumerA, sharedSeq, [sharedRef]),
        ],
      },
      removals: [remove(ownerCol, [baseRef, sharedRef])],
      sources: [baseRef],
    };

    const result = compareMigrationSequenceSharedDefaults(input);
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'sequence-lost-with-owner',
          sequence: sharedSeq,
          owner: ownerCol,
          consumers: [
            { beforeColumn: consumerB, afterColumn: consumerB, dependencyState: 'sequence' },
            { beforeColumn: consumerA, afterColumn: consumerA, dependencyState: 'sequence' },
          ],
          sources: [
            src('migrations/001_orders.sql', 4),
            src('migrations/002_billing.sql', 7),
            baseRef,
            sharedRef,
          ],
        },
      ],
    });
  });

  it('excludes removed consumers from surviving consumer diagnostics', () => {
    const sharedSeq = seqId('public', 'shared_id_seq');
    const ownerCol = col('public', 'legacy_a', 'id');
    const removedConsumer = col('public', 'legacy_b', 'id');

    const result = compareMigrationSequenceSharedDefaults({
      before: {
        complete: true,
        sequences: [seqDef('public', 'shared_id_seq', { state: 'owned', owner: ownerCol })],
      },
      beforeDefaults: {
        complete: true,
        defaults: [seqDefault(ownerCol, sharedSeq), seqDefault(removedConsumer, sharedSeq)],
      },
      afterDefaults: {
        complete: true,
        defaults: [],
      },
      removals: [
        remove(ownerCol, [src('migrations/010.sql', 2)]),
        remove(removedConsumer, [src('migrations/010.sql', 5)]),
      ],
      sources: [baseRef],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('excludes consumers whose default is replaced or removed', () => {
    const sharedSeq = seqId('public', 'shared_id_seq');
    const replacementSeq = seqId('public', 'replacement_id_seq');
    const ownerCol = col('public', 'old_parent', 'id');
    const replacedWithNone = col('public', 'child_none', 'ref_id');
    const replacedWithOther = col('public', 'child_other', 'ref_id');
    const defaultDropped = col('public', 'child_dropped', 'ref_id');

    const result = compareMigrationSequenceSharedDefaults({
      before: {
        complete: true,
        sequences: [seqDef('public', 'shared_id_seq', { state: 'owned', owner: ownerCol })],
      },
      beforeDefaults: {
        complete: true,
        defaults: [
          seqDefault(replacedWithNone, sharedSeq),
          seqDefault(replacedWithOther, sharedSeq),
          seqDefault(defaultDropped, sharedSeq),
        ],
      },
      afterDefaults: {
        complete: true,
        defaults: [
          { column: replacedWithNone, dependency: { state: 'none' } },
          seqDefault(replacedWithOther, replacementSeq),
        ],
      },
      removals: [remove(ownerCol, [src('migrations/010.sql', 4)])],
      sources: [baseRef],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('tracks renamed surviving consumers via explicit column correspondence', () => {
    const sharedSeq = seqId('public', 'shared_id_seq');
    const ownerCol = col('public', 'old_parent', 'id');
    const beforeConsumer = col('public', 'orders', 'legacy_id');
    const afterConsumer = col('public', 'orders_v2', 'order_id');

    const result = compareMigrationSequenceSharedDefaults({
      before: {
        complete: true,
        sequences: [seqDef('public', 'shared_id_seq', { state: 'owned', owner: ownerCol })],
      },
      columnCorrespondence: [{ before: beforeConsumer, after: afterConsumer }],
      beforeDefaults: {
        complete: true,
        defaults: [seqDefault(beforeConsumer, sharedSeq)],
      },
      afterDefaults: {
        complete: true,
        defaults: [seqDefault(afterConsumer, sharedSeq)],
      },
      removals: [remove(ownerCol, [src('migrations/010.sql', 9)])],
      sources: [baseRef],
    });

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.consumers).toEqual([
      { beforeColumn: beforeConsumer, afterColumn: afterConsumer, dependencyState: 'sequence' },
    ]);
  });

  it('keeps schema-qualified homonyms distinct across sequences, tables, and columns', () => {
    const publicSeq = seqId('public', 'orders_id_seq');
    const auditSeq = seqId('audit', 'orders_id_seq');
    const publicOwner = col('public', 'orders', 'id');
    const auditOwner = col('audit', 'orders', 'id');
    const publicConsumer = col('public', 'order_items', 'order_id');
    const auditConsumer = col('audit', 'order_items', 'order_id');

    const result = compareMigrationSequenceSharedDefaults({
      before: {
        complete: true,
        sequences: [
          seqDef('public', 'orders_id_seq', { state: 'owned', owner: publicOwner }),
          seqDef('audit', 'orders_id_seq', { state: 'owned', owner: auditOwner }),
        ],
      },
      beforeDefaults: {
        complete: true,
        defaults: [seqDefault(publicConsumer, publicSeq), seqDefault(auditConsumer, auditSeq)],
      },
      afterDefaults: {
        complete: true,
        defaults: [seqDefault(publicConsumer, publicSeq), seqDefault(auditConsumer, auditSeq)],
      },
      removals: [remove(publicOwner, [src('migrations/010.sql', 3)])],
      sources: [baseRef],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-lost-with-owner',
        sequence: publicSeq,
        owner: publicOwner,
        consumers: [
          {
            beforeColumn: publicConsumer,
            afterColumn: publicConsumer,
            dependencyState: 'sequence',
          },
        ],
        sources: [src('migrations/010.sql', 3), baseRef],
      },
    ]);
  });

  it('accepts safe ordered ownership transfer and safe ordered detachment before removal', () => {
    const transferSeq = seqId('public', 'transfer_seq');
    const detachSeq = seqId('public', 'detach_seq');
    const transferOwner = col('public', 'old_t', 'id');
    const detachOwner = col('public', 'old_d', 'id');
    const newOwner = col('public', 'new_t', 'id');

    const result = compareMigrationSequenceSharedDefaults({
      before: {
        complete: true,
        sequences: [
          seqDef('public', 'transfer_seq', { state: 'owned', owner: transferOwner }),
          seqDef('public', 'detach_seq', { state: 'owned', owner: detachOwner }),
        ],
      },
      beforeDefaults: {
        complete: true,
        defaults: [
          seqDefault(newOwner, transferSeq),
          seqDefault(col('public', 'kept_d', 'id'), detachSeq),
        ],
      },
      afterDefaults: {
        complete: true,
        defaults: [
          seqDefault(newOwner, transferSeq),
          seqDefault(col('public', 'kept_d', 'id'), detachSeq),
        ],
      },
      removals: [
        remove(transferOwner, [src('migrations/010.sql', 20)], 2),
        remove(detachOwner, [src('migrations/010.sql', 25)], 4),
      ],
      ownershipChanges: [
        {
          kind: 'transfer',
          sequence: transferSeq,
          newOwner,
          order: 1,
          sources: [src('migrations/010.sql', 10)],
        },
        {
          kind: 'detach',
          sequence: detachSeq,
          order: 3,
          sources: [src('migrations/010.sql', 15)],
        },
      ],
      sources: [baseRef],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('reports sequence loss when ownership transfer or detachment happens after removal, or transfers to a removed column', () => {
    const lateSeq = seqId('public', 'late_seq');
    const badTargetSeq = seqId('public', 'bad_target_seq');
    const lateOwner = col('public', 'old_late', 'id');
    const badOwner = col('public', 'old_bad', 'id');
    const alsoRemoved = col('public', 'also_removed', 'id');
    const consumerA = col('public', 'keep_a', 'id');
    const consumerB = col('public', 'keep_b', 'id');

    const result = compareMigrationSequenceSharedDefaults({
      before: {
        complete: true,
        sequences: [
          seqDef('public', 'late_seq', { state: 'owned', owner: lateOwner }),
          seqDef('public', 'bad_target_seq', { state: 'owned', owner: badOwner }),
        ],
      },
      beforeDefaults: {
        complete: true,
        defaults: [seqDefault(consumerA, lateSeq), seqDefault(consumerB, badTargetSeq)],
      },
      afterDefaults: {
        complete: true,
        defaults: [seqDefault(consumerA, lateSeq), seqDefault(consumerB, badTargetSeq)],
      },
      removals: [
        remove(lateOwner, [src('migrations/010.sql', 2)], 1),
        remove(badOwner, [src('migrations/010.sql', 3)], 2),
        remove(alsoRemoved, [src('migrations/010.sql', 4)], 3),
      ],
      ownershipChanges: [
        {
          kind: 'detach',
          sequence: lateSeq,
          order: 2,
          sources: [src('migrations/010.sql', 10)],
        },
        {
          kind: 'transfer',
          sequence: badTargetSeq,
          newOwner: alsoRemoved,
          order: 1,
          sources: [src('migrations/010.sql', 11)],
        },
      ],
      sources: [baseRef],
    });

    expect(result.diagnostics.map((d) => [d.sequence.sequence, d.code])).toEqual([
      ['bad_target_seq', 'sequence-lost-with-owner'],
      ['late_seq', 'sequence-lost-with-owner'],
    ]);
  });

  it('reports ambiguous operation ordering for missing, equal, or multiple ownership changes', () => {
    const missingOrderSeq = seqId('public', 'missing_order_seq');
    const equalOrderSeq = seqId('public', 'equal_order_seq');
    const multiChangeSeq = seqId('public', 'multi_change_seq');
    const owner1 = col('public', 't1', 'id');
    const owner2 = col('public', 't2', 'id');
    const owner3 = col('public', 't3', 'id');
    const kept1 = col('public', 'k1', 'id');
    const kept2 = col('public', 'k2', 'id');
    const kept3 = col('public', 'k3', 'id');

    const result = compareMigrationSequenceSharedDefaults({
      before: {
        complete: true,
        sequences: [
          seqDef('public', 'missing_order_seq', { state: 'owned', owner: owner1 }),
          seqDef('public', 'equal_order_seq', { state: 'owned', owner: owner2 }),
          seqDef('public', 'multi_change_seq', { state: 'owned', owner: owner3 }),
        ],
      },
      beforeDefaults: {
        complete: true,
        defaults: [
          seqDefault(kept1, missingOrderSeq),
          seqDefault(kept2, equalOrderSeq),
          seqDefault(kept3, multiChangeSeq),
        ],
      },
      afterDefaults: {
        complete: true,
        defaults: [
          seqDefault(kept1, missingOrderSeq),
          seqDefault(kept2, equalOrderSeq),
          seqDefault(kept3, multiChangeSeq),
        ],
      },
      removals: [
        remove(owner1, [src('migrations/010.sql', 1)]),
        remove(owner2, [src('migrations/010.sql', 2)], 5),
        remove(owner3, [src('migrations/010.sql', 3)], 10),
      ],
      ownershipChanges: [
        {
          kind: 'detach',
          sequence: missingOrderSeq,
          sources: [src('migrations/010.sql', 11)],
        },
        {
          kind: 'transfer',
          sequence: equalOrderSeq,
          newOwner: kept2,
          order: 5,
          sources: [src('migrations/010.sql', 12)],
        },
        {
          kind: 'detach',
          sequence: multiChangeSeq,
          order: 1,
          sources: [src('migrations/010.sql', 13)],
        },
        {
          kind: 'transfer',
          sequence: multiChangeSeq,
          newOwner: kept3,
          order: 2,
          sources: [src('migrations/010.sql', 14)],
        },
      ],
      sources: [baseRef],
    });

    expect(result.diagnostics.map((d) => [d.sequence.sequence, d.code])).toEqual([
      ['equal_order_seq', 'sequence-ownership-order-ambiguous'],
      ['missing_order_seq', 'sequence-ownership-order-ambiguous'],
      ['multi_change_seq', 'sequence-ownership-order-ambiguous'],
    ]);
  });

  it('reports inconclusive consumer state when after default dependency is unknown', () => {
    const sharedSeq = seqId('public', 'shared_id_seq');
    const ownerCol = col('public', 'old_tbl', 'id');
    const consumer = col('public', 'surviving_tbl', 'id');

    const result = compareMigrationSequenceSharedDefaults({
      before: {
        complete: true,
        sequences: [seqDef('public', 'shared_id_seq', { state: 'owned', owner: ownerCol })],
      },
      beforeDefaults: {
        complete: true,
        defaults: [seqDefault(consumer, sharedSeq)],
      },
      afterDefaults: {
        complete: true,
        defaults: [{ column: consumer, dependency: { state: 'unknown' } }],
      },
      removals: [remove(ownerCol, [src('migrations/010.sql', 3)])],
      sources: [baseRef],
    });

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('sequence-consumer-inconclusive');
    expect(result.diagnostics[0]?.consumers).toEqual([
      { beforeColumn: consumer, afterColumn: consumer, dependencyState: 'unknown' },
    ]);
  });

  it('ignores unowned and unknown-ownership sequences', () => {
    const ownerCol = col('public', 'old_tbl', 'id');
    const consumer = col('public', 'surviving_tbl', 'id');

    const result = compareMigrationSequenceSharedDefaults({
      before: {
        complete: true,
        sequences: [
          seqDef('public', 'unowned_seq', { state: 'unowned' }),
          seqDef('public', 'unknown_seq', { state: 'unknown' }),
        ],
      },
      beforeDefaults: {
        complete: true,
        defaults: [
          seqDefault(consumer, seqId('public', 'unowned_seq')),
          seqDefault(col('public', 'other', 'id'), seqId('public', 'unknown_seq')),
        ],
      },
      afterDefaults: {
        complete: true,
        defaults: [
          seqDefault(consumer, seqId('public', 'unowned_seq')),
          seqDefault(col('public', 'other', 'id'), seqId('public', 'unknown_seq')),
        ],
      },
      removals: [remove(ownerCol, [src('migrations/010.sql', 3)])],
      sources: [baseRef],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('is deterministic under reordered inputs and does not mutate input', () => {
    const seqZ = seqId('public', 'z_seq');
    const seqA = seqId('alpha', 'a_seq');
    const ownerZ = col('public', 'z_owner', 'id');
    const ownerA = col('alpha', 'a_owner', 'id');
    const c1 = col('public', 'c1', 'id');
    const c2 = col('public', 'c2', 'id');
    const c3 = col('alpha', 'c3', 'id');

    const inputA: MigrationSequenceSharedDefaultsInput = {
      before: {
        complete: true,
        sequences: [
          seqDef('public', 'z_seq', { state: 'owned', owner: ownerZ }),
          seqDef('alpha', 'a_seq', { state: 'owned', owner: ownerA }),
        ],
      },
      beforeDefaults: {
        complete: true,
        defaults: [seqDefault(c2, seqZ), seqDefault(c1, seqZ), seqDefault(c3, seqA)],
      },
      afterDefaults: {
        complete: true,
        defaults: [seqDefault(c2, seqZ), seqDefault(c1, seqZ), seqDefault(c3, seqA)],
      },
      removals: [
        remove(ownerZ, [src('migrations/010.sql', 9)]),
        remove(ownerA, [src('migrations/010.sql', 2)]),
      ],
      sources: [src('migrations/010.sql', 20), src('migrations/001.sql', 1)],
    };

    const inputB: MigrationSequenceSharedDefaultsInput = {
      before: { complete: true, sequences: [...inputA.before.sequences].reverse() },
      beforeDefaults: { complete: true, defaults: [...inputA.beforeDefaults.defaults].reverse() },
      afterDefaults: { complete: true, defaults: [...inputA.afterDefaults.defaults].reverse() },
      removals: [...inputA.removals].reverse(),
      sources: [...inputA.sources].reverse(),
    };

    const snapshot = structuredClone(inputA);
    const resultA = compareMigrationSequenceSharedDefaults(inputA);
    const resultB = compareMigrationSequenceSharedDefaults(inputB);

    expect(inputA).toEqual(snapshot);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics.map((d) => `${d.sequence.schema}.${d.sequence.sequence}`)).toEqual([
      'alpha.a_seq',
      'public.z_seq',
    ]);
  });

  it('rejects incomplete inventories, invalid identities, duplicate entries, invalid sources, and bad bounds', () => {
    const valid: MigrationSequenceSharedDefaultsInput = {
      before: {
        complete: true,
        sequences: [seqDef('public', 's', { state: 'owned', owner: col('public', 't', 'id') })],
      },
      beforeDefaults: { complete: true, defaults: [] },
      afterDefaults: { complete: true, defaults: [] },
      removals: [],
      sources: [baseRef],
    };

    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        before: { ...valid.before, complete: false },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        beforeDefaults: { ...valid.beforeDefaults, complete: false },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        afterDefaults: { ...valid.afterDefaults, complete: false },
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        sources: [baseRef, baseRef],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        before: {
          complete: true,
          sequences: [seqDef('public', 'bad\nseq', { state: 'unowned' })],
        },
      }),
    ).toThrow('invalid identity');

    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        before: {
          complete: true,
          sequences: [seqDef('public', 'a'.repeat(257), { state: 'unowned' })],
        },
      }),
    ).toThrow('invalid identity');

    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        removals: [remove(col('public', 't', 'id'), [baseRef], -1)],
      }),
    ).toThrow('invalid order');

    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        columnCorrespondence: [
          { before: col('public', 'a', 'id'), after: col('public', 'b', 'id') },
          { before: col('public', 'a', 'id'), after: col('public', 'c', 'id') },
        ],
      }),
    ).toThrow('invalid correspondence');

    const manySequences = Array.from({ length: 10001 }, (_, i) =>
      seqDef('public', `seq_${i}`, { state: 'unowned' }),
    );
    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        before: { complete: true, sequences: manySequences },
      }),
    ).toThrow('invalid inventory');

    const manySources = Array.from({ length: 101 }, (_, i) => src('migrations/001.sql', i + 1));
    expect(() =>
      compareMigrationSequenceSharedDefaults({
        ...valid,
        sources: manySources,
      }),
    ).toThrow('invalid input');
  });
});
