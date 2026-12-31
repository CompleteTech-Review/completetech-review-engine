import { describe, expect, it } from 'vitest';
import {
  compareMigrationSequenceOwnership,
  type MigrationSequenceOwnershipInput,
  type SequenceDefinition,
} from '../src/migration-sequence-ownership.js';

const owner = (schema: string, table: string, column: string) => ({ schema, table, column });
const seq = (
  schema: string,
  sequence: string,
  ownership: SequenceDefinition['ownership'],
): SequenceDefinition => ({
  schema,
  sequence,
  ownership,
});
const ref = { path: 'migrations/004_sequences.sql', line: 12 };

const base = (): MigrationSequenceOwnershipInput => ({
  before: {
    complete: true,
    sequences: [
      seq('public', 'orders_id_seq', { state: 'owned', owner: owner('public', 'orders', 'id') }),
      seq('audit', 'orders_id_seq', { state: 'owned', owner: owner('audit', 'orders', 'id') }),
    ],
  },
  after: {
    complete: true,
    sequences: [
      seq('public', 'orders_id_seq', { state: 'unowned' }),
      seq('audit', 'orders_id_seq', { state: 'owned', owner: owner('audit', 'orders', 'id') }),
    ],
  },
  sources: [ref],
});

describe('migration sequence ownership', () => {
  it('reports an owned sequence becoming unowned while keeping same-name schemas distinct', () => {
    const result = compareMigrationSequenceOwnership(base());
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'sequence-ownership-lost',
          sequence: { schema: 'public', sequence: 'orders_id_seq' },
          beforeOwner: owner('public', 'orders', 'id'),
          afterOwnership: { state: 'unowned' },
          sources: [ref],
        },
      ],
    });
  });

  it('reports ownership transfer to a different table, column, or schema', () => {
    const input: MigrationSequenceOwnershipInput = {
      before: {
        complete: true,
        sequences: [
          seq('public', 'col_seq', { state: 'owned', owner: owner('public', 'items', 'id') }),
          seq('public', 'tbl_seq', { state: 'owned', owner: owner('public', 'items', 'id') }),
          seq('public', 'sch_seq', { state: 'owned', owner: owner('public', 'items', 'id') }),
        ],
      },
      after: {
        complete: true,
        sequences: [
          seq('public', 'col_seq', { state: 'owned', owner: owner('public', 'items', 'alt_id') }),
          seq('public', 'tbl_seq', {
            state: 'owned',
            owner: owner('public', 'archive_items', 'id'),
          }),
          seq('public', 'sch_seq', { state: 'owned', owner: owner('billing', 'items', 'id') }),
        ],
      },
      sources: [ref],
    };

    const result = compareMigrationSequenceOwnership(input);
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-ownership-transferred',
        sequence: { schema: 'public', sequence: 'col_seq' },
        beforeOwner: owner('public', 'items', 'id'),
        afterOwnership: { state: 'owned', owner: owner('public', 'items', 'alt_id') },
        sources: [ref],
      },
      {
        code: 'sequence-ownership-transferred',
        sequence: { schema: 'public', sequence: 'sch_seq' },
        beforeOwner: owner('public', 'items', 'id'),
        afterOwnership: { state: 'owned', owner: owner('billing', 'items', 'id') },
        sources: [ref],
      },
      {
        code: 'sequence-ownership-transferred',
        sequence: { schema: 'public', sequence: 'tbl_seq' },
        beforeOwner: owner('public', 'items', 'id'),
        afterOwnership: { state: 'owned', owner: owner('public', 'archive_items', 'id') },
        sources: [ref],
      },
    ]);
  });

  it('distinguishes unknown after ownership from explicit removal of ownership', () => {
    const input = base();
    const result = compareMigrationSequenceOwnership({
      ...input,
      after: {
        complete: true,
        sequences: [
          seq('public', 'orders_id_seq', { state: 'unknown' }),
          seq('audit', 'orders_id_seq', { state: 'owned', owner: owner('audit', 'orders', 'id') }),
        ],
      },
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-ownership-inconclusive',
        sequence: { schema: 'public', sequence: 'orders_id_seq' },
        beforeOwner: owner('public', 'orders', 'id'),
        afterOwnership: { state: 'unknown' },
        sources: [ref],
      },
    ]);
  });

  it('detects owner changes even when extra sequence parameters remain unchanged', () => {
    const withParams = (
      ownership: SequenceDefinition['ownership'],
    ): SequenceDefinition & { start: number; increment: number; cache: number } => ({
      ...seq('public', 'invoice_seq', ownership),
      start: 1,
      increment: 1,
      cache: 1,
    });
    const result = compareMigrationSequenceOwnership({
      before: {
        complete: true,
        sequences: [withParams({ state: 'owned', owner: owner('public', 'invoices', 'id') })],
      },
      after: {
        complete: true,
        sequences: [withParams({ state: 'owned', owner: owner('public', 'receipts', 'id') })],
      },
      sources: [ref],
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('sequence-ownership-transferred');
  });

  it('ignores initially unowned, initially unknown, newly created, removed, and unchanged sequences', () => {
    const input: MigrationSequenceOwnershipInput = {
      before: {
        complete: true,
        sequences: [
          seq('public', 'unowned_stay', { state: 'unowned' }),
          seq('public', 'unowned_attach', { state: 'unowned' }),
          seq('public', 'unowned_unknown', { state: 'unowned' }),
          seq('public', 'unknown_before', { state: 'unknown' }),
          seq('public', 'removed_seq', { state: 'owned', owner: owner('public', 'old', 'id') }),
          seq('public', 'unchanged_seq', { state: 'owned', owner: owner('public', 'users', 'id') }),
        ],
      },
      after: {
        complete: true,
        sequences: [
          seq('public', 'unowned_stay', { state: 'unowned' }),
          seq('public', 'unowned_attach', {
            state: 'owned',
            owner: owner('public', 'events', 'id'),
          }),
          seq('public', 'unowned_unknown', { state: 'unknown' }),
          seq('public', 'unknown_before', { state: 'unowned' }),
          seq('public', 'created_seq', { state: 'owned', owner: owner('public', 'new_tbl', 'id') }),
          seq('public', 'unchanged_seq', { state: 'owned', owner: owner('public', 'users', 'id') }),
        ],
      },
      sources: [ref],
    };
    expect(compareMigrationSequenceOwnership(input)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('preserves exact case-sensitive schema and identifier names', () => {
    const result = compareMigrationSequenceOwnership({
      before: {
        complete: true,
        sequences: [
          seq('Public', 'Orders_Seq', { state: 'owned', owner: owner('Public', 'Orders', 'Id') }),
          seq('public', 'Orders_Seq', { state: 'owned', owner: owner('public', 'Orders', 'Id') }),
        ],
      },
      after: {
        complete: true,
        sequences: [
          seq('Public', 'Orders_Seq', { state: 'owned', owner: owner('public', 'Orders', 'Id') }),
          seq('public', 'Orders_Seq', { state: 'owned', owner: owner('public', 'Orders', 'Id') }),
        ],
      },
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-ownership-transferred',
        sequence: { schema: 'Public', sequence: 'Orders_Seq' },
        beforeOwner: owner('Public', 'Orders', 'Id'),
        afterOwnership: { state: 'owned', owner: owner('public', 'Orders', 'Id') },
        sources: [ref],
      },
    ]);
  });

  it('is deterministic under reordered inputs and does not mutate input', () => {
    const inputA: MigrationSequenceOwnershipInput = {
      before: {
        complete: true,
        sequences: [
          seq('public', 'z_seq', { state: 'owned', owner: owner('public', 'z', 'id') }),
          seq('alpha', 'a_seq', { state: 'owned', owner: owner('alpha', 'a', 'id') }),
        ],
      },
      after: {
        complete: true,
        sequences: [
          seq('public', 'z_seq', { state: 'unowned' }),
          seq('alpha', 'a_seq', { state: 'unknown' }),
        ],
      },
      sources: [ref, { path: 'migrations/001.sql', line: 3 }],
    };
    const inputB: MigrationSequenceOwnershipInput = {
      before: { complete: true, sequences: [...inputA.before.sequences].reverse() },
      after: { complete: true, sequences: [...inputA.after.sequences].reverse() },
      sources: [...inputA.sources].reverse(),
    };
    const copy = structuredClone(inputA);
    const resultA = compareMigrationSequenceOwnership(inputA);
    const resultB = compareMigrationSequenceOwnership(inputB);
    expect(inputA).toEqual(copy);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics.map((d) => `${d.sequence.schema}.${d.sequence.sequence}`)).toEqual([
      'alpha.a_seq',
      'public.z_seq',
    ]);
    expect(resultA.diagnostics[0]?.sources).toEqual([{ path: 'migrations/001.sql', line: 3 }, ref]);
  });

  it('rejects incomplete inventories, duplicates, malformed ownership, and invalid sources', () => {
    const input = base();
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        before: {
          complete: true,
          sequences: [input.before.sequences[0]!, input.before.sequences[0]!],
        },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        after: {
          complete: true,
          sequences: [
            {
              schema: 'public',
              sequence: 'bad_owned',
              ownership: { state: 'owned' } as unknown as SequenceDefinition['ownership'],
            },
          ],
        },
      }),
    ).toThrow('invalid ownership');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        after: {
          complete: true,
          sequences: [
            {
              schema: 'public',
              sequence: 'bad_unowned',
              ownership: {
                state: 'unowned',
                owner: owner('public', 't', 'id'),
              } as unknown as SequenceDefinition['ownership'],
            },
          ],
        },
      }),
    ).toThrow('invalid ownership');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        after: {
          complete: true,
          sequences: [
            {
              schema: 'public',
              sequence: 'bad_state',
              ownership: { state: 'detached' } as unknown as SequenceDefinition['ownership'],
            },
          ],
        },
      }),
    ).toThrow('invalid ownership');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        sources: [],
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        sources: [ref, ref],
      }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        before: {
          complete: true,
          sequences: [seq('public', 'bad\nname', { state: 'unowned' })],
        },
      }),
    ).toThrow('invalid identity');
    expect(() =>
      compareMigrationSequenceOwnership({
        ...input,
        before: {
          complete: true,
          sequences: [seq('public', 'a'.repeat(257), { state: 'unowned' })],
        },
      }),
    ).toThrow('invalid identity');
  });

  it('enforces entry and source count bounds', () => {
    const manySequences = Array.from({ length: 10001 }, (_, i) =>
      seq('public', `seq_${i}`, { state: 'unowned' }),
    );
    expect(() =>
      compareMigrationSequenceOwnership({
        before: { complete: true, sequences: manySequences },
        after: { complete: true, sequences: [] },
        sources: [ref],
      }),
    ).toThrow('invalid inventory');

    const manySources = Array.from({ length: 101 }, (_, i) => ({
      path: 'migrations/001.sql',
      line: i + 1,
    }));
    expect(() =>
      compareMigrationSequenceOwnership({
        ...base(),
        sources: manySources,
      }),
    ).toThrow('invalid input');
  });
});
