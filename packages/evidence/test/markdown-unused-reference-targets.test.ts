import { describe, expect, it } from 'vitest';
import { findMarkdownUnusedReferenceTargets } from '../src/markdown-unused-reference-targets.js';

const inventory = (
  documentPath: string,
  definitions: { label: string; line: number }[],
  linkUses: { label: string; line: number }[] = [],
  imageUses: { label: string; line: number }[] = [],
) => ({ documentPath, complete: true, definitions, linkUses, imageUses });

describe('bounded Markdown unused reference targets', () => {
  it('reports only a lost final use, with the head definition and static tool evidence', () => {
    const result = findMarkdownUnusedReferenceTargets({
      base: [
        inventory(
          'docs/readme.md',
          [{ label: 'shared', line: 20 }],
          [
            { label: 'shared', line: 2 },
            { label: 'shared', line: 4 },
          ],
        ),
      ],
      head: [
        inventory(
          'docs/readme.md',
          [{ label: 'shared', line: 22 }],
          [{ label: 'shared', line: 2 }],
        ),
      ],
    });
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      diagnostics: [],
    });

    const lost = findMarkdownUnusedReferenceTargets({
      base: [
        inventory('docs/readme.md', [{ label: 'gone', line: 20 }], [{ label: 'gone', line: 2 }]),
      ],
      head: [inventory('docs/readme.md', [{ label: 'gone', line: 25 }])],
    });
    expect(lost.diagnostics).toEqual([
      { code: 'lost-final-use', documentPath: 'docs/readme.md', line: 25 },
    ]);
  });

  it('counts image and link uses together and scopes shared labels to each document', () => {
    const result = findMarkdownUnusedReferenceTargets({
      base: [
        inventory('docs/a.md', [{ label: 'same', line: 20 }], [{ label: 'same', line: 2 }]),
        inventory('docs/b.md', [{ label: 'same', line: 30 }], [], [{ label: 'same', line: 3 }]),
      ],
      head: [
        inventory('docs/a.md', [{ label: 'same', line: 21 }]),
        inventory('docs/b.md', [{ label: 'same', line: 31 }], [], [{ label: 'same', line: 3 }]),
      ],
    });
    expect(result.diagnostics).toEqual([
      { code: 'lost-final-use', documentPath: 'docs/a.md', line: 21 },
    ]);
  });

  it('supports document moves through an explicit rename mapping', () => {
    const result = findMarkdownUnusedReferenceTargets({
      base: [
        inventory('docs/old.md', [{ label: 'moved', line: 20 }], [{ label: 'moved', line: 2 }]),
      ],
      head: [inventory('docs/new.md', [{ label: 'moved', line: 8 }])],
      renameMappings: [{ from: 'docs/old.md', to: 'docs/new.md' }],
    });
    expect(result.diagnostics).toEqual([
      { code: 'lost-final-use', documentPath: 'docs/new.md', line: 8 },
    ]);
  });

  it('skips removed definitions, changed definitions with retained uses, ambiguity, and incomplete inventories', () => {
    const result = findMarkdownUnusedReferenceTargets({
      base: [
        inventory(
          'docs/readme.md',
          [
            { label: 'removed', line: 10 },
            { label: 'changed', line: 11 },
            { label: 'duplicate', line: 12 },
            { label: 'duplicate', line: 13 },
            { label: 'uncertain', line: 14 },
          ],
          [
            { label: 'removed', line: 2 },
            { label: 'changed', line: 3 },
            { label: 'duplicate', line: 4 },
            { label: 'uncertain', line: 5 },
          ],
        ),
      ],
      head: [
        {
          ...inventory(
            'docs/readme.md',
            [
              { label: 'changed', line: 21 },
              { label: 'duplicate', line: 22 },
              { label: 'duplicate', line: 23 },
              { label: 'uncertain', line: 24 },
            ],
            [{ label: 'changed', line: 3 }],
          ),
          complete: false,
        },
      ],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects oversized and malformed inventories', () => {
    expect(() =>
      findMarkdownUnusedReferenceTargets({
        base: [inventory('docs/readme.md', [], Array(1001).fill({ label: 'x', line: 1 }))],
        head: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
