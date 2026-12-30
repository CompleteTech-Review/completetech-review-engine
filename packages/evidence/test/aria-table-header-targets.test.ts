import { describe, expect, it } from 'vitest';
import {
  ARIA_TABLE_HEADER_TARGETS_VERSION,
  evaluateAriaTableHeaderTargets,
} from '../src/aria-table-header-targets.js';

const tool = 'aria-table-header-targets';
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool,
      toolVersion: ARIA_TABLE_HEADER_TARGETS_VERSION,
      rule: 'table-headers',
      findingType: 'semantics' as const,
      wcag: ['1.3.1'],
    },
  ],
};
const loc = (line: number, path = 'src/page.html') => ({ path, line, column: 1 });
const cell = (
  kind: 'header' | 'data',
  line: number,
  rest: { id?: string; headers?: string } = {},
) => ({ kind, location: loc(line), ...rest });
const doc = (
  tables: unknown[],
  coverage: 'complete' | 'partial' = 'complete',
  path = 'src/page.html',
) => ({ path, coverage, tables });
const table = (id: string, cells: unknown[]) => ({ id, cells });
const run = (documents: unknown[]) =>
  evaluateAriaTableHeaderTargets({ documents } as never, 'table-headers', mappings);

describe('explicit table header target inventory', () => {
  it('accepts multiple valid whitespace separated headers and repeated tokens', () => {
    const result = run([
      doc([
        table('outer', [
          cell('header', 1, { id: 'row' }),
          cell('header', 2, { id: 'col' }),
          cell('data', 3, { headers: ' row\tcol  row ' }),
        ]),
      ]),
    ]);
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('distinguishes missing IDs, data cells, cross-table headers and duplicate IDs', () => {
    const result = run([
      doc([
        table('one', [
          cell('header', 1, { id: 'local' }),
          cell('data', 2, { id: 'ordinary' }),
          cell('data', 3, { headers: 'absent ordinary elsewhere dup' }),
        ]),
        table('two', [cell('header', 4, { id: 'elsewhere' }), cell('header', 5, { id: 'dup' })]),
        table('three', [cell('header', 6, { id: 'dup' })]),
      ]),
    ]);
    expect(result.diagnostics.map(({ code }) => code).sort()).toEqual(
      ['missing-target', 'data-cell-target', 'cross-table-target', 'ambiguous-duplicate-id'].sort(),
    );
    expect(result.diagnostics.find(({ code }) => code === 'data-cell-target')).toMatchObject({
      source: loc(3),
      target: loc(2),
      evidenceLevel: 'static_tool',
      wcag: ['1.3.1'],
    });
    expect(result.diagnostics.find(({ code }) => code === 'cross-table-target')).toMatchObject({
      source: loc(3),
      target: loc(4),
    });
    expect(result.diagnostics.find(({ code }) => code === 'ambiguous-duplicate-id')).toMatchObject({
      targets: [loc(5), loc(6)],
    });
  });

  it('resolves IDs within their document and keeps nested table identity distinct', () => {
    const result = run([
      doc([
        table('outer', [cell('data', 2, { headers: 'h' })]),
        table('nested', [cell('header', 3, { id: 'h' })]),
      ]),
      doc(
        [
          table('other-doc', [
            { kind: 'header', id: 'h', location: loc(8, 'src/other.html') },
            { kind: 'data', headers: 'h', location: loc(9, 'src/other.html') },
          ]),
        ],
        'complete',
        'src/other.html',
      ),
    ]);
    expect(result.diagnostics.map((item) => item.code)).toEqual(['cross-table-target']);
    expect(result.diagnostics[0]).toMatchObject({ target: loc(3) });
  });

  it('marks unresolved references incomplete when table coverage is partial', () => {
    expect(
      run([doc([table('partial', [cell('data', 2, { headers: 'not-seen' })])], 'partial')]),
    ).toMatchObject({
      status: 'incomplete',
      diagnostics: [{ code: 'incomplete-coverage', source: loc(2), token: 'not-seen' }],
    });
  });

  it('keeps the result incomplete when partial coverage currently has no unresolved token', () => {
    expect(
      run([
        doc(
          [table('partial', [cell('header', 1, { id: 'h' }), cell('data', 2, { headers: 'h' })])],
          'partial',
        ),
      ]),
    ).toMatchObject({ status: 'incomplete', diagnostics: [] });
  });

  it('maps caller rule metadata and caps evidence at static_tool', () => {
    const result = run([doc([table('t', [cell('data', 2, { headers: 'missing' })])])]);
    expect(result.diagnostics[0]).toMatchObject({
      rule: 'table-headers',
      mapping: 'mapped',
      findingType: 'semantics',
      evidenceLevel: 'static_tool',
    });
  });

  it('rejects malformed or oversized normalized inventories', () => {
    expect(() =>
      run([doc([table('t', [cell('data', 2, { headers: 'x' })]), table('t', [])])]),
    ).toThrow('invalid normalized input');
    expect(() => run([doc([table('t', [cell('data', 0, { headers: 'x' })])])])).toThrow(
      'invalid normalized input',
    );
  });
});
