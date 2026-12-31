import { describe, expect, it } from 'vitest';
import { evaluateAriaListboxSelection } from '../src/aria-listbox-selection.js';

const listbox = (id: string, treeScope = 'document', overrides = {}) => ({
  id,
  treeScope,
  multiselect: false,
  complete: true,
  dynamic: false,
  focusedOptionId: null,
  activeDescendantOptionId: null,
  ...overrides,
});
const option = (id: string, ownerId: string | null, line: number, overrides = {}) => ({
  id,
  ownerId,
  treeScope: 'document',
  selected: true,
  location: { path: 'src/form.tsx', line },
  ...overrides,
});
const run = (listboxes: ReturnType<typeof listbox>[], options: ReturnType<typeof option>[]) =>
  evaluateAriaListboxSelection({ listboxes, options });

describe('ARIA listbox selection', () => {
  it('reports distinct selected options owned by one known single-select listbox', () => {
    expect(
      run([listbox('choices')], [option('a', 'choices', 4), option('b', 'choices', 8)]),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'multiple_selected_options',
          ownerId: 'choices',
          treeScope: 'document',
          locations: [
            { path: 'src/form.tsx', line: 4 },
            { path: 'src/form.tsx', line: 8 },
          ],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it('uses effective listbox ownership for optgroup options and scopes adjacent listboxes and IDs', () => {
    const result = run(
      [listbox('same'), listbox('nearby'), listbox('same', 'shadow')],
      [
        option('a', 'same', 1),
        option('b', 'same', 2),
        option('c', 'nearby', 3),
        option('d', 'nearby', 4),
        option('e', 'same', 5, { treeScope: 'shadow' }),
        option('f', 'same', 6, { treeScope: 'shadow' }),
      ],
    );
    expect(result.diagnostics).toHaveLength(3);
    expect(result.diagnostics.map((item) => [item.treeScope, item.ownerId])).toEqual([
      ['document', 'nearby'],
      ['document', 'same'],
      ['shadow', 'same'],
    ]);
  });

  it('ignores multiselect controls and keeps focus and active descendant separate', () => {
    expect(
      run(
        [
          listbox('choices', 'document', {
            multiselect: true,
            focusedOptionId: 'a',
            activeDescendantOptionId: 'b',
          }),
        ],
        [option('a', 'choices', 1), option('b', 'choices', 2)],
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [], uncertainty: [] });
  });

  it('collapses identical duplicate rows and marks conflicting duplicates uncertain', () => {
    const same = option('a', 'choices', 1);
    expect(run([listbox('choices')], [same, { ...same }]).diagnostics).toEqual([]);
    expect(run([listbox('choices')], [same, { ...same, selected: false }])).toMatchObject({
      status: 'incomplete',
      diagnostics: [],
      uncertainty: [{ reason: 'conflicting_option_rows' }],
    });
  });

  it('returns uncertainty for unknown ownership, state, multiselect semantics and incomplete snapshots', () => {
    const result = run(
      [
        listbox('known'),
        listbox('unknown', 'document', { multiselect: 'unknown' }),
        listbox('partial', 'document', { complete: false }),
        listbox('dynamic', 'document', { dynamic: true }),
      ],
      [
        option('a', null, 1),
        option('b', 'known', 2, { selected: 'unknown' }),
        option('c', 'unknown', 3),
        option('d', 'partial', 4),
        option('e', 'dynamic', 5),
      ],
    );
    expect(result.status).toBe('incomplete');
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainty.length).toBeGreaterThanOrEqual(5);
  });

  it('does not infer selection from focus or active descendant', () => {
    expect(
      run(
        [listbox('choices', 'document', { focusedOptionId: 'a', activeDescendantOptionId: 'b' })],
        [
          option('a', 'choices', 1, { selected: false }),
          option('b', 'choices', 2, { selected: false }),
        ],
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('rejects malformed and over-limit normalized inputs', () => {
    expect(() => run([listbox('bad/id')], [])).toThrow('invalid normalized input');
    expect(() =>
      evaluateAriaListboxSelection({
        listboxes: [],
        options: Array(1001).fill(option('a', 'x', 1)),
      }),
    ).toThrow('invalid normalized input');
  });
});
