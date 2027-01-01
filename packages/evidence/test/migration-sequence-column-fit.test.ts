import { describe, expect, it } from 'vitest';
import { compareMigrationSequenceColumnFit } from '../src/migration-sequence-column-fit.js';

const source = { path: 'migrations/004.sql', line: 12 };
const column = (
  schema: string,
  table: string,
  name: string,
  min: string,
  max: string,
  sequence: { schema: string; name: string },
) => ({ schema, table, column: name, min, max, sequence });
const sequence = (
  schema: string,
  name: string,
  start: string,
  increment: string,
  min: string,
  max: string,
) => ({ schema, name, start, increment, min, max, cycle: false as const });
const inv = (columns: ReturnType<typeof column>[], sequences: ReturnType<typeof sequence>[]) => ({
  complete: true,
  columns,
  sequences,
});
const compare = (before: ReturnType<typeof inv>, after: ReturnType<typeof inv>) =>
  compareMigrationSequenceColumnFit({ before, after, sources: [source] });
const colId = { schema: 'app', table: 'orders', column: 'id' };
const seqId = { schema: 'app', name: 'orders_id_seq' };

describe('migration sequence column fit', () => {
  it('reports a newly reachable value outside the retained column bounds exactly', () => {
    const result = compare(
      inv(
        [column('app', 'orders', 'id', '1', '9007199254740993', seqId)],
        [sequence('app', 'orders_id_seq', '1', '1', '1', '9007199254740993')],
      ),
      inv(
        [column('app', 'orders', 'id', '1', '9007199254740993', seqId)],
        [sequence('app', 'orders_id_seq', '1', '1', '1', '9007199254740994')],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-column-fit-lost',
        column: colId,
        sequence: seqId,
        reachable: { min: '1', max: '9007199254740994' },
        bounds: { min: '1', max: '9007199254740993' },
        sources: [source],
      },
    ]);
  });

  it('uses reachable endpoints for decreasing steps and does not round to an unreachable bound', () => {
    const safe = inv(
      [column('app', 'orders', 'id', '-20', '20', seqId)],
      [sequence('app', 'orders_id_seq', '19', '-6', '-20', '20')],
    );
    const out = inv(
      [column('app', 'orders', 'id', '-20', '20', seqId)],
      [sequence('app', 'orders_id_seq', '19', '-6', '-21', '20')],
    );
    expect(compare(safe, out).diagnostics).toEqual([]);
    expect(
      compare(
        out,
        inv(
          [column('app', 'orders', 'id', '-20', '20', seqId)],
          [sequence('app', 'orders_id_seq', '19', '-6', '-25', '20')],
        ),
      ).diagnostics[0]?.code,
    ).toBe('sequence-column-fit-lost');
  });

  it('reports each retained column linked to a shared sequence in stable qualified order', () => {
    const before = inv(
      [
        column('z', 't', 'id', '1', '10', { schema: 'z', name: 'shared' }),
        column('a', 't', 'id', '1', '10', { schema: 'a', name: 'shared' }),
      ],
      [sequence('z', 'shared', '1', '1', '1', '10'), sequence('a', 'shared', '1', '1', '1', '10')],
    );
    const after = inv(before.columns, [
      sequence('z', 'shared', '1', '1', '1', '11'),
      sequence('a', 'shared', '1', '1', '1', '11'),
    ]);
    const diagnostics = compare(before, after).diagnostics;
    expect(diagnostics.map((item) => item.column.schema)).toEqual(['a', 'z']);
  });

  it('suppresses existing mismatches and marks unknown linked sequence state', () => {
    const mismatch = inv(
      [column('app', 'orders', 'id', '1', '5', seqId)],
      [sequence('app', 'orders_id_seq', '1', '1', '1', '9')],
    );
    expect(compare(mismatch, mismatch).diagnostics).toEqual([]);
    const unknown = inv([column('app', 'orders', 'id', '1', '5', seqId)], []);
    expect(compare(unknown, unknown).diagnostics[0]?.code).toBe('sequence-column-fit-unknown');
  });

  it('rejects malformed, duplicate and oversized inventories and source lists', () => {
    const valid = inv(
      [column('app', 'orders', 'id', '1', '5', seqId)],
      [sequence('app', 'orders_id_seq', '1', '1', '1', '5')],
    );
    expect(() =>
      compare({ ...valid, columns: [valid.columns[0]!, valid.columns[0]!] }, valid),
    ).toThrow('invalid inventory');
    expect(() =>
      compare(inv([column('app', 'orders', 'id', '1.2', '5', seqId)], valid.sequences), valid),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationSequenceColumnFit({ before: valid, after: valid, sources: [] }),
    ).toThrow('invalid input');
  });
});
