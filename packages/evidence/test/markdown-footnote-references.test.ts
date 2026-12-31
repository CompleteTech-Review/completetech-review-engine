import { describe, expect, it } from 'vitest';
import { compareMarkdownFootnoteReferences } from '../src/markdown-footnote-references.js';

const use = (id: string, label: string, line: number, documentPath = 'docs/readme.md') => ({
  occurrenceId: id,
  label,
  line,
  documentPath,
});
const definition = (label: string, line: number, documentPath = 'docs/readme.md') => ({
  label,
  line,
  documentPath,
});
const snapshot = (
  uses: ReturnType<typeof use>[],
  definitions: ReturnType<typeof definition>[],
  complete = true,
) => ({
  complete,
  uses,
  definitions,
});

describe('Markdown footnote reference regressions', () => {
  it('reports every retained reference that loses its definition at its head position', () => {
    const result = compareMarkdownFootnoteReferences({
      base: snapshot([use('a', 'note', 2), use('b', 'note', 4)], [definition('note', 10)]),
      head: snapshot([use('b', 'note', 12), use('a', 'note', 8)], []),
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'retained-reference-unresolved',
        resolution: 'missing-definition',
        occurrenceId: 'a',
        documentPath: 'docs/readme.md',
        line: 8,
      },
      {
        code: 'retained-reference-unresolved',
        resolution: 'missing-definition',
        occurrenceId: 'b',
        documentPath: 'docs/readme.md',
        line: 12,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('note');
  });

  it('handles repeated references, moved definitions, and a removed reference with its definition', () => {
    const result = compareMarkdownFootnoteReferences({
      base: snapshot(
        [use('retained', 'shared', 2), use('removed', 'gone', 3)],
        [definition('shared', 20), definition('gone', 21)],
      ),
      head: snapshot(
        [use('retained', 'shared', 9), use('new-a', 'absent', 11), use('new-b', 'absent', 13)],
        [definition('shared', 40)],
      ),
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'new-reference-unresolved',
        resolution: 'missing-definition',
        occurrenceId: 'new-a',
        documentPath: 'docs/readme.md',
        line: 11,
      },
      {
        code: 'new-reference-unresolved',
        resolution: 'missing-definition',
        occurrenceId: 'new-b',
        documentPath: 'docs/readme.md',
        line: 13,
      },
    ]);
  });

  it('keeps labels document scoped and duplicate definitions ambiguous', () => {
    const result = compareMarkdownFootnoteReferences({
      base: snapshot([], []),
      head: snapshot(
        [use('cross-file', 'same', 2), use('duplicate', 'dup', 4)],
        [definition('same', 8, 'docs/other.md'), definition('dup', 9), definition('dup', 10)],
      ),
    });
    expect(
      result.diagnostics.map(({ resolution, occurrenceId }) => [resolution, occurrenceId]),
    ).toEqual([
      ['missing-definition', 'cross-file'],
      ['ambiguous-definition', 'duplicate'],
    ]);
  });

  it('preserves incomplete inventory outcomes for retained and new references', () => {
    const result = compareMarkdownFootnoteReferences({
      base: snapshot([use('retained', 'known', 2)], [definition('known', 10)]),
      head: snapshot([use('retained', 'known', 7), use('new', 'unknown', 8)], [], false),
    });
    expect(
      result.diagnostics.map(({ code, resolution, occurrenceId }) => [
        code,
        resolution,
        occurrenceId,
      ]),
    ).toEqual([
      ['retained-reference-unresolved', 'incomplete-inventory', 'retained'],
      ['new-reference-unresolved', 'incomplete-inventory', 'new'],
    ]);
  });

  it('rejects duplicate occurrence IDs and oversized input', () => {
    const clean = snapshot([], []);
    expect(() =>
      compareMarkdownFootnoteReferences({
        base: clean,
        head: snapshot([use('same', 'x', 1), use('same', 'x', 2)], []),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareMarkdownFootnoteReferences({
        base: clean,
        head: snapshot(
          Array.from({ length: 1001 }, (_, i) => use(String(i), 'x', i + 1)),
          [],
        ),
      }),
    ).toThrow('invalid normalized input');
  });
});
