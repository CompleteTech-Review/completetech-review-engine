import { describe, expect, it } from 'vitest';
import {
  compareMarkdownTableColumnFit,
  type MarkdownTableColumnFitSnapshot,
} from '../src/markdown-table-column-fit.js';

const row = (rowId: string, line: number, ...cells: string[]) => ({ rowId, line, cells });
const table = (
  tableId: string,
  line: number,
  cells: string[],
  rows: ReturnType<typeof row>[],
  documentPath = 'docs/guide.md',
) => ({ documentPath, tableId, header: { line, cells }, rows });
const snapshot = (...tables: ReturnType<typeof table>[]) => ({ complete: true, tables });
const compare = (before: MarkdownTableColumnFitSnapshot, after: MarkdownTableColumnFitSnapshot) =>
  compareMarkdownTableColumnFit({ before, after });

const pair = ['Name', 'Value'];
const base = snapshot(table('options', 1, pair, [row('first', 3, 'a', 'b')]));
const short = snapshot(table('options', 1, pair, [row('first', 3, 'a')]));

describe('Markdown table column fit', () => {
  it('locates each newly short or long row against its header after a reorder', () => {
    const before = snapshot(
      table('options', 2, pair, [row('z', 4, 'a', 'b'), row('a', 5, 'c', 'd')]),
    );
    const after = snapshot(
      table('options', 10, pair, [row('a', 12, 'private prose'), row('z', 13, 'a', 'b', 'c', 'd')]),
    );
    const common = {
      documentPath: 'docs/guide.md',
      tableId: 'options',
      header: { before: { line: 2, width: 2 }, after: { line: 10, width: 2 } },
      changedWidth: 'row',
      evidenceLevel: 'static_tool',
    };
    expect(compare(before, after)).toEqual({
      helperVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      unresolved: [],
      findings: [
        {
          ...common,
          rows: [
            {
              rowId: 'a',
              code: 'missing-cells',
              count: 1,
              before: { line: 5, width: 2 },
              after: { line: 12, width: 1 },
            },
          ],
        },
        {
          ...common,
          rows: [
            {
              rowId: 'z',
              code: 'extra-cells',
              count: 2,
              before: { line: 4, width: 2 },
              after: { line: 13, width: 4 },
            },
          ],
        },
      ],
    });
  });

  it('groups rows left behind by a header edit and distinguishes simultaneous width edits', () => {
    const before = snapshot(
      table('t', 1, pair, [
        row('z', 3, 'a', 'b'),
        row('a', 4, 'x', 'y'),
        row('both', 5, '1', '2'),
        row('kept', 6, '3', '4'),
        row('old', 7, '5'),
      ]),
    );
    const after = snapshot(
      table(
        't',
        8,
        [...pair, 'Type'],
        [
          row('z', 12, 'a', 'b'),
          row('a', 10, 'x', 'y'),
          row('both', 11, '1'),
          row('kept', 13, '3', '4', '5'),
          row('old', 14, '5'),
        ],
      ),
    );
    const original = structuredClone({ before, after });
    const result = compare(before, after);
    expect({ before, after }).toEqual(original);
    expect(result.findings).toMatchObject([
      {
        changedWidth: 'header',
        header: { before: { line: 1, width: 2 }, after: { line: 8, width: 3 } },
        rows: [
          { rowId: 'a', code: 'missing-cells', count: 1, before: { line: 4 }, after: { line: 10 } },
          { rowId: 'z', code: 'missing-cells', count: 1, before: { line: 3 }, after: { line: 12 } },
        ],
      },
      { changedWidth: 'both', rows: [{ rowId: 'both', code: 'missing-cells', count: 2 }] },
    ]);
    const reversed = (s: typeof before) =>
      snapshot(...s.tables.map((t) => ({ ...t, rows: t.rows.toReversed() })));
    expect(compare(reversed(before), reversed(after))).toEqual(result);
  });

  it('keeps tables in one file and reused IDs in other documents independent', () => {
    const before = [
      table('b', 1, pair, [row('r', 3, 'a', 'b')]),
      table('a', 8, ['Only'], [row('r', 10, 'c')]),
      table('a', 1, pair, [row('r', 3, 'd', 'e')], 'docs/other.md'),
    ];
    const after = [
      table('a', 1, ['Only'], [row('r', 3, 'a', 'b')]),
      table('b', 8, ['Only'], [row('r', 10, 'c', 'd')]),
      table('a', 1, pair, [row('r', 3, 'd')], 'docs/other.md'),
    ];
    const result = compare(snapshot(...before), snapshot(...after));
    expect(result.findings).toMatchObject([
      {
        documentPath: 'docs/guide.md',
        tableId: 'a',
        changedWidth: 'row',
        rows: [{ code: 'extra-cells' }],
      },
      {
        documentPath: 'docs/guide.md',
        tableId: 'b',
        changedWidth: 'header',
        rows: [{ code: 'extra-cells' }],
      },
      {
        documentPath: 'docs/other.md',
        tableId: 'a',
        changedWidth: 'row',
        rows: [{ code: 'missing-cells' }],
      },
    ]);
    expect(compare(snapshot(...before.toReversed()), snapshot(...after.toReversed()))).toEqual(
      result,
    );
  });

  it('uses parser cells for escaped pipes, code spans, empty cells and optional edge pipes', () => {
    // Only the supplied cells count, even when the parser attaches source excerpts.
    const edged = { ...row('edges', 3, 'a\\|b', '`x|y`'), source: '| a\\|b | `x|y` |' };
    const bare = { ...row('edges', 3, 'a\\|b', '`x|y`'), source: 'a\\|b | `x|y`' };
    const before = snapshot(
      table('t', 1, pair, [
        edged,
        row('empty', 4, 'a', ''),
        row('code', 5, ...pair),
        row('escape', 6, ...pair),
      ]),
    );
    const after = snapshot(
      table(
        't',
        1,
        ['A\\|B', '`C|D`'],
        [bare, row('empty', 4, '', 'b'), row('code', 5, '`x|y`'), row('escape', 6, 'a\\|b')],
      ),
    );
    expect(compare(before, after).findings).toMatchObject([
      { rows: [{ rowId: 'code', code: 'missing-cells', count: 1 }] },
      { rows: [{ rowId: 'escape', code: 'missing-cells', count: 1 }] },
    ]);
  });

  it('ignores repairs, existing mismatches even if worsened, and unmatched identities', () => {
    expect(compare(short, base).findings).toEqual([]);
    expect(compare(short, short).findings).toEqual([]);
    const long = snapshot(table('options', 1, pair, [row('first', 3, 'a', 'b', 'c')]));
    expect(compare(long, short).findings).toEqual([]);
    expect(
      compare(short, snapshot(table('options', 1, [...pair, 'third'], [row('first', 3, 'a')])))
        .findings,
    ).toEqual([]);
    for (const replacement of [
      snapshot(table('options', 1, pair, [row('new', 3, 'a')])),
      snapshot(table('new', 1, pair, [row('first', 3, 'a')])),
      snapshot(table('options', 1, pair, [row('first', 3, 'a')], 'docs/moved.md')),
      snapshot(),
    ]) {
      expect(compare(base, replacement).findings).toEqual([]);
    }
  });

  it.each(['before', 'after', 'both'])(
    'reports incomplete parsing on %s without claiming regressions',
    (side) => {
      const result = compare(
        { ...base, complete: side === 'after' },
        { ...short, complete: side === 'before' },
      );
      expect(result.findings).toEqual([]);
      expect(result.unresolved).toEqual([
        { reason: 'incomplete-inventory', side, evidenceLevel: 'static_tool' },
      ]);
    },
  );

  it('preserves uncertainty even if the parser returned no tables', () => {
    expect(compare(base, { complete: false, tables: [] }).unresolved).toHaveLength(1);
  });

  it('rejects ambiguous identities and locations, malformed cells and unbounded inputs generically', () => {
    const original = base.tables[0]!;
    const invalid = [
      null,
      { tables: [] },
      { complete: true, tables: {} },
      snapshot(original, { ...original, header: { line: 6, cells: pair }, rows: [] }),
      snapshot(original, table('other', 1, pair, [])),
      snapshot(table('t', 1, pair, [row('r', 3, 'a'), row('r', 4, 'b')])),
      snapshot(table('t', 1, pair, [row('r', 3, 'a'), row('s', 3, 'b')])),
      snapshot(table('t', 2, pair, [row('r', 1, 'a')])),
      snapshot(table('t', 0, pair, [])),
      snapshot(table('t', 1, pair, [row('r', 3.5, 'a')])),
      {
        complete: true,
        tables: [{ ...original, rows: [{ rowId: 'r', line: { toString: null }, cells: pair }] }],
      },
      snapshot(table('', 1, pair, [])),
      snapshot(table('t'.repeat(257), 1, pair, [])),
      snapshot(table('t', 1, pair, [row('bad\n', 3, 'a')])),
      ...['../a.md', '/a.md', 'a\\b.md', 'a//b.md', './a.md', 'p'.repeat(513)].map((path) =>
        snapshot(table('t', 1, pair, [], path)),
      ),
      snapshot(table('t', 1, [], [])),
      snapshot(table('t', 1, pair, [row('r', 3)])),
      snapshot(table('t', 1, ['c'.repeat(2049)], [])),
      snapshot(table('t', 1, pair, [row('r', 3, 'private\ntext')])),
      snapshot(table('t', 1, new Array<string>(2), [])),
      snapshot({ ...original, rows: new Array<ReturnType<typeof row>>(1) }),
      {
        complete: true,
        tables: [{ ...original, rows: [{ rowId: 'r', line: 3, cells: 'raw | row' }] }],
      },
      snapshot(
        table('t', 1, Array<string>(500).fill('x'), []),
        table('u', 4, Array<string>(501).fill('y'), []),
      ),
    ];
    for (const bad of invalid) {
      expect(() => compare(bad as MarkdownTableColumnFitSnapshot, short)).toThrow(
        /^invalid normalized input$/,
      );
      expect(() =>
        compare({ ...base, complete: false }, bad as MarkdownTableColumnFitSnapshot),
      ).toThrow(/^invalid normalized input$/);
    }
  });

  it('accepts the inclusive path, ID, cell text and aggregate cell limits', () => {
    const limit = snapshot(
      table('t'.repeat(256), 1, Array<string>(1000).fill('a'.repeat(2048)), [], 'p'.repeat(512)),
    );
    expect(compare(limit, limit).findings).toEqual([]);
  });
});
