import { describe, expect, it } from 'vitest';
import { compareMarkdownReferenceShadowing as compare } from '../src/markdown-reference-shadowing.js';

const use = (
  referenceId: string,
  label: string,
  line: number,
  documentId = 'doc-a',
  sourcePath = 'docs/guide.md',
) => ({
  referenceId,
  documentId,
  sourcePath,
  line,
  label,
});
const definition = (
  definitionId: string,
  label: string,
  line: number,
  order: number,
  documentId = 'doc-a',
  sourcePath = 'docs/guide.md',
) => ({
  definitionId,
  documentId,
  sourcePath,
  line,
  order,
  label,
  destination: `/target/${definitionId}`,
});
const revision = (
  uses: ReturnType<typeof use>[],
  definitions: ReturnType<typeof definition>[],
  winners: { documentId: string; label: string; definitionId: string }[],
  complete = true,
) => ({ complete, uses, definitions, winners });

describe('Markdown reference shadowing', () => {
  it('reports only retained definitions newly shadowed by an earlier renderer winner', () => {
    const before = revision(
      [
        use('full-use', 'guide', 2),
        use('collapsed-use', 'guide', 4),
        use('shortcut-use', 'guide', 6),
      ],
      [definition('old', 'guide', 20, 20)],
      [{ documentId: 'doc-a', label: 'guide', definitionId: 'old' }],
    );
    const after = revision(
      before.uses,
      [definition('new', 'guide', 10, 10), definition('old', 'guide', 20, 20)],
      [{ documentId: 'doc-a', label: 'guide', definitionId: 'new' }],
    );
    expect(compare({ before, after })).toEqual({
      helperVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      complete: true,
      shadowings: [
        {
          documentId: 'doc-a',
          label: 'guide',
          shadowedDefinition: { definitionId: 'old', sourcePath: 'docs/guide.md', line: 20 },
          winningDefinition: { definitionId: 'new', sourcePath: 'docs/guide.md', line: 10 },
          affectedUses: [
            { referenceId: 'collapsed-use', sourcePath: 'docs/guide.md', line: 4 },
            { referenceId: 'full-use', sourcePath: 'docs/guide.md', line: 2 },
            { referenceId: 'shortcut-use', sourcePath: 'docs/guide.md', line: 6 },
          ],
        },
      ],
    });
  });

  it('does not call edits, removals, later duplicates, or unchanged winners shadowing', () => {
    const before = revision(
      [use('r', 'guide', 2)],
      [definition('old', 'guide', 20, 20)],
      [{ documentId: 'doc-a', label: 'guide', definitionId: 'old' }],
    );
    const cases = [
      revision(
        [use('r', 'guide', 2)],
        [definition('old', 'guide', 20, 20)],
        [{ documentId: 'doc-a', label: 'guide', definitionId: 'old' }],
      ),
      revision(
        [use('r', 'guide', 2)],
        [{ ...definition('old', 'guide', 21, 20), destination: '/edited' }],
        [{ documentId: 'doc-a', label: 'guide', definitionId: 'old' }],
      ),
      revision(
        [use('r', 'guide', 2)],
        [definition('new', 'guide', 30, 30), definition('old', 'guide', 20, 20)],
        [{ documentId: 'doc-a', label: 'guide', definitionId: 'old' }],
      ),
      revision([use('r', 'guide', 2)], [], []),
    ];
    for (const after of cases) expect(compare({ before, after }).shadowings).toEqual([]);
  });

  it('matches spelling variants only through renderer-normalized labels and isolates documents', () => {
    const before = revision(
      [
        use('same-doc', 'normalized label', 2),
        use('other-doc', 'normalized label', 3, 'doc-b', 'docs/other.md'),
      ],
      [
        definition('old-a', 'normalized label', 20, 20),
        definition('old-b', 'normalized label', 21, 21, 'doc-b', 'docs/other.md'),
      ],
      [
        { documentId: 'doc-a', label: 'normalized label', definitionId: 'old-a' },
        { documentId: 'doc-b', label: 'normalized label', definitionId: 'old-b' },
      ],
    );
    const after = revision(
      [
        use('same-doc', 'normalized label', 2),
        use('other-doc', 'normalized label', 3, 'doc-b', 'docs/other.md'),
      ],
      [
        definition('new-a', 'normalized label', 5, 5),
        definition('old-a', 'normalized label', 20, 20),
        definition('old-b', 'normalized label', 21, 21, 'doc-b', 'docs/other.md'),
      ],
      [
        { documentId: 'doc-a', label: 'normalized label', definitionId: 'new-a' },
        { documentId: 'doc-b', label: 'normalized label', definitionId: 'old-b' },
      ],
    );
    expect(compare({ before, after }).shadowings.map((item) => item.documentId)).toEqual(['doc-a']);
  });

  it('returns identical sorted results when caller inventories are reordered', () => {
    const before = revision(
      [use('z', 'z label', 8), use('a', 'a label', 2)],
      [definition('old-z', 'z label', 20, 20), definition('old-a', 'a label', 10, 10)],
      [
        { documentId: 'doc-a', label: 'z label', definitionId: 'old-z' },
        { documentId: 'doc-a', label: 'a label', definitionId: 'old-a' },
      ],
    );
    const after = revision(
      before.uses,
      [
        definition('new-z', 'z label', 5, 5),
        definition('old-z', 'z label', 20, 20),
        definition('new-a', 'a label', 4, 4),
        definition('old-a', 'a label', 10, 10),
      ],
      [
        { documentId: 'doc-a', label: 'z label', definitionId: 'new-z' },
        { documentId: 'doc-a', label: 'a label', definitionId: 'new-a' },
      ],
    );
    const expected = compare({ before, after });
    expect(
      compare({
        before,
        after: {
          ...after,
          uses: [...after.uses].reverse(),
          definitions: [...after.definitions].reverse(),
          winners: [...after.winners].reverse(),
        },
      }),
    ).toEqual(expected);
    expect(expected.shadowings.map((item) => item.label)).toEqual(['a label', 'z label']);
  });

  it('withholds shadowing claims when either caller parse is incomplete', () => {
    const before = revision(
      [use('r', 'guide', 2)],
      [definition('old', 'guide', 20, 20)],
      [{ documentId: 'doc-a', label: 'guide', definitionId: 'old' }],
    );
    const after = revision(
      [use('r', 'guide', 2)],
      [definition('new', 'guide', 10, 10), definition('old', 'guide', 20, 20)],
      [{ documentId: 'doc-a', label: 'guide', definitionId: 'new' }],
    );
    expect(compare({ before, after: { ...after, complete: false } })).toMatchObject({
      complete: false,
      shadowings: [],
      evidenceLevel: 'static_tool',
    });
  });

  it('rejects duplicate identities, inconsistent winners, and out-of-bounds inventories', () => {
    const empty = revision([], [], []);
    expect(() =>
      compare({ before: empty, after: { ...empty, uses: [use('r', 'x', 1), use('r', 'x', 2)] } }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare({ before: empty, after: revision([], [definition('d', 'x', 1, 1)], []) }),
    ).toThrow('invalid normalized input');
    expect(() => compare({ before: empty, after: revision([], [], [], true) })).not.toThrow();
    expect(() =>
      compare({ before: empty, after: revision(Array(1001).fill(use('r', 'x', 1)), [], []) }),
    ).toThrow('invalid normalized input');
  });
});
