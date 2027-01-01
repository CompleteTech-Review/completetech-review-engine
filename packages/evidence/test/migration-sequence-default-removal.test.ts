import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationSequenceDefaultRemoval,
  type DeclaredSequence,
  type SequenceDefaultObservation,
} from '../src/migration-sequence-default-removal.js';
import type { MigrationSource } from '../src/migration-column-delta.js';

const column = (schema: string, table: string, column: string) => ({ schema, table, column });
const sequence = (schema: string, sequence: string, path: string, line: number) => ({
  schema,
  sequence,
  sources: [{ path, line }],
});
const dependency = (
  schema: string,
  table: string,
  columnName: string,
  sequenceId?: { schema: string; sequence: string },
  state: SequenceDefaultObservation['dependency']['state'] = sequenceId ? 'sequence' : 'none',
): SequenceDefaultObservation => ({
  column: column(schema, table, columnName),
  dependency: state === 'sequence' ? { state, sequence: sequenceId! } : { state },
});
const ref = { path: 'migrations/008.sql', line: 17 };

const base = (): {
  before: { complete: boolean; sequences: DeclaredSequence[] };
  after: { complete: boolean; sequences: DeclaredSequence[] };
  beforeDefaults: SequenceDefaultObservation[];
  afterDefaults: SequenceDefaultObservation[];
  sequenceRenames: {
    from: { schema: string; sequence: string };
    to: { schema: string; sequence: string };
  }[];
  sources: MigrationSource[];
} => ({
  before: {
    complete: true,
    sequences: [sequence('public', 'account_id_seq', 'migrations/001.sql', 4)],
  },
  after: { complete: true, sequences: [] },
  beforeDefaults: [
    dependency('public', 'accounts', 'id', { schema: 'public', sequence: 'account_id_seq' }),
  ],
  afterDefaults: [
    dependency('public', 'accounts', 'id', { schema: 'public', sequence: 'account_id_seq' }),
  ],
  sequenceRenames: [],
  sources: [ref],
});

describe('migration sequence default removal', () => {
  it('reports a retained dangling default with the former declaration attribution', () => {
    expect(analyzeMigrationSequenceDefaultRemoval(base()).diagnostics).toEqual([
      {
        code: 'sequence-default-dangling',
        column: column('public', 'accounts', 'id'),
        formerSequence: {
          schema: 'public',
          sequence: 'account_id_seq',
          sources: [{ path: 'migrations/001.sql', line: 4 }],
        },
        sources: [ref],
      },
    ]);
  });

  it('keeps equal sequence names in different schemas distinct and supports shared dependencies', () => {
    const input = base();
    input.before.sequences = [
      sequence('public', 'id_seq', 'migrations/public.sql', 3),
      sequence('audit', 'id_seq', 'migrations/audit.sql', 8),
    ];
    input.beforeDefaults = [
      dependency('public', 'users', 'id', { schema: 'public', sequence: 'id_seq' }),
      dependency('public', 'events', 'id', { schema: 'public', sequence: 'id_seq' }),
      dependency('audit', 'users', 'id', { schema: 'audit', sequence: 'id_seq' }),
    ];
    input.afterDefaults = [...input.beforeDefaults];
    expect(analyzeMigrationSequenceDefaultRemoval(input).diagnostics.map((d) => d.column)).toEqual([
      column('audit', 'users', 'id'),
      column('public', 'events', 'id'),
      column('public', 'users', 'id'),
    ]);
    expect(analyzeMigrationSequenceDefaultRemoval(input).diagnostics[0]?.formerSequence).toEqual({
      schema: 'audit',
      sequence: 'id_seq',
      sources: [{ path: 'migrations/audit.sql', line: 8 }],
    });
  });

  it('ignores removed defaults, coordinated retargets, and surviving renamed sequences', () => {
    const input = base();
    input.before.sequences = [sequence('public', 'old_seq', 'migrations/001.sql', 2)];
    input.after.sequences = [sequence('public', 'new_seq', 'migrations/002.sql', 5)];
    input.beforeDefaults = [
      dependency('public', 'removed', 'id', { schema: 'public', sequence: 'old_seq' }),
      dependency('public', 'retargeted', 'id', { schema: 'public', sequence: 'old_seq' }),
      dependency('public', 'renamed', 'id', { schema: 'public', sequence: 'old_seq' }),
    ];
    input.afterDefaults = [
      dependency('public', 'removed', 'id', undefined, 'none'),
      dependency('public', 'retargeted', 'id', { schema: 'public', sequence: 'new_seq' }),
      dependency('public', 'renamed', 'id', { schema: 'public', sequence: 'old_seq' }),
    ];
    input.sequenceRenames = [
      {
        from: { schema: 'public', sequence: 'old_seq' },
        to: { schema: 'public', sequence: 'new_seq' },
      },
    ];
    expect(analyzeMigrationSequenceDefaultRemoval(input).diagnostics).toEqual([]);
  });

  it('requires both a resolved base dependency and a retained head dependency', () => {
    const input = base();
    input.beforeDefaults.push(
      dependency('public', 'unresolved', 'id', { schema: 'other', sequence: 'id_seq' }),
    );
    input.beforeDefaults.push(
      dependency('public', 'no_head', 'id', { schema: 'public', sequence: 'account_id_seq' }),
    );
    input.afterDefaults.push(
      dependency('public', 'unresolved', 'id', { schema: 'other', sequence: 'id_seq' }),
    );
    input.afterDefaults.push(dependency('public', 'no_head', 'id', undefined, 'unknown'));
    input.afterDefaults = input.afterDefaults.filter((entry) => entry.column.table !== 'accounts');
    expect(analyzeMigrationSequenceDefaultRemoval(input).diagnostics).toEqual([]);
  });

  it('is deterministic under reordered inputs and rejects ambiguous or incomplete inventories', () => {
    const input = base();
    input.before.sequences.push(sequence('audit', 'z_seq', 'migrations/009.sql', 2));
    input.afterDefaults.push(
      dependency('audit', 'events', 'id', { schema: 'audit', sequence: 'z_seq' }),
    );
    input.beforeDefaults.push(
      dependency('audit', 'events', 'id', { schema: 'audit', sequence: 'z_seq' }),
    );
    input.sources.push({ path: 'migrations/007.sql', line: 2 });
    const reversed = structuredClone(input);
    reversed.before.sequences.reverse();
    reversed.beforeDefaults.reverse();
    reversed.afterDefaults.reverse();
    reversed.sources.reverse();
    expect(analyzeMigrationSequenceDefaultRemoval(reversed)).toEqual(
      analyzeMigrationSequenceDefaultRemoval(input),
    );
    expect(() =>
      analyzeMigrationSequenceDefaultRemoval({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      analyzeMigrationSequenceDefaultRemoval({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() =>
      analyzeMigrationSequenceDefaultRemoval({
        ...input,
        before: {
          complete: true,
          sequences: [input.before.sequences[0]!, input.before.sequences[0]!],
        },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      analyzeMigrationSequenceDefaultRemoval({
        ...input,
        beforeDefaults: [...input.beforeDefaults, input.beforeDefaults[0]!],
      }),
    ).toThrow('conflicting observation');
    expect(() =>
      analyzeMigrationSequenceDefaultRemoval({
        ...input,
        sequenceRenames: [
          {
            from: { schema: 'public', sequence: 'account_id_seq' },
            to: { schema: 'public', sequence: 'target' },
          },
          {
            from: { schema: 'audit', sequence: 'z_seq' },
            to: { schema: 'public', sequence: 'target' },
          },
        ],
      }),
    ).toThrow('conflicting rename');
  });
});
