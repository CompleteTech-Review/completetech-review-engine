import { describe, expect, it } from 'vitest';
import { compareMarkdownFootnoteBodyRetargets } from '../src/markdown-footnote-body-retarget.js';

const use = (
  occurrenceId: string,
  label: string,
  line: number,
  documentPath = 'docs/guide.md',
) => ({
  occurrenceId,
  label,
  line,
  documentPath,
});

const definition = (
  definitionId: string,
  label: string,
  line: number,
  documentPath = 'docs/guide.md',
) => ({
  definitionId,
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

describe('Markdown footnote body retargeting', () => {
  it('reports retained uses when two labels swap logical definitions', () => {
    const result = compareMarkdownFootnoteBodyRetargets({
      base: snapshot(
        [use('occ-b', '2', 8), use('occ-a', '1', 3)],
        [definition('def-alpha', '1', 20), definition('def-beta', '2', 25)],
      ),
      head: snapshot(
        [use('occ-b', '2', 11), use('occ-a', '1', 4)],
        [definition('def-beta', '1', 22), definition('def-alpha', '2', 27)],
      ),
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'retained-reference-retargeted',
          occurrenceId: 'occ-a',
          documentPath: 'docs/guide.md',
          baseLine: 3,
          headLine: 4,
          baseDefinitionLine: 20,
          headDefinitionLine: 22,
        },
        {
          code: 'retained-reference-retargeted',
          occurrenceId: 'occ-b',
          documentPath: 'docs/guide.md',
          baseLine: 8,
          headLine: 11,
          baseDefinitionLine: 25,
          headDefinitionLine: 27,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('def-alpha');
    expect(JSON.stringify(result)).not.toContain('def-beta');
  });

  it('ignores consistently renumbered labels, moved definitions, and simple body edits', () => {
    const result = compareMarkdownFootnoteBodyRetargets({
      base: snapshot(
        [use('occ-1', '1', 2), use('occ-2', '2', 5)],
        [definition('def-a', '1', 10), definition('def-b', '2', 12)],
      ),
      head: snapshot(
        [use('occ-1', '2', 4), use('occ-2', '3', 9)],
        [definition('def-a', '2', 40), definition('def-b', '3', 55)],
      ),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('scopes uses and definitions to their exact document path', () => {
    const result = compareMarkdownFootnoteBodyRetargets({
      base: snapshot(
        [use('shared-id', 'note', 2, 'docs/a.md'), use('shared-id', 'note', 3, 'docs/b.md')],
        [
          definition('def-a', 'note', 10, 'docs/a.md'),
          definition('def-b', 'note', 20, 'docs/b.md'),
        ],
      ),
      head: snapshot(
        [use('shared-id', 'note', 2, 'docs/a.md'), use('shared-id', 'note', 6, 'docs/b.md')],
        [
          definition('def-a', 'note', 15, 'docs/a.md'),
          definition('def-c', 'note', 25, 'docs/b.md'),
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'retained-reference-retargeted',
        occurrenceId: 'shared-id',
        documentPath: 'docs/b.md',
        baseLine: 3,
        headLine: 6,
        baseDefinitionLine: 20,
        headDefinitionLine: 25,
      },
    ]);
  });

  it('omits removed uses and new uses that have no base counterpart', () => {
    const result = compareMarkdownFootnoteBodyRetargets({
      base: snapshot([use('removed', '1', 2)], [definition('def-old', '1', 10)]),
      head: snapshot([use('added', '1', 2)], [definition('def-new', '1', 10)]),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('skips ambiguous duplicate definitions and incomplete resolution in either snapshot', () => {
    const result = compareMarkdownFootnoteBodyRetargets({
      base: snapshot(
        [
          use('ambig-head', 'a', 2),
          use('ambig-base', 'b', 3),
          use('missing-base', 'c', 4),
          use('missing-head', 'd', 5),
        ],
        [
          definition('def-a1', 'a', 10),
          definition('def-b1', 'b', 11),
          definition('def-b2', 'b', 12),
          definition('def-d1', 'd', 13),
        ],
      ),
      head: snapshot(
        [
          use('ambig-head', 'a', 2),
          use('ambig-base', 'b', 3),
          use('missing-base', 'c', 4),
          use('missing-head', 'd', 5),
        ],
        [
          definition('def-a2', 'a', 20),
          definition('def-a3', 'a', 21),
          definition('def-b3', 'b', 22),
          definition('def-c1', 'c', 23),
        ],
        false,
      ),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('preserves exact caller-normalized label matching without extra folding', () => {
    const result = compareMarkdownFootnoteBodyRetargets({
      base: snapshot([use('occ', 'Note', 2)], [definition('def-upper', 'Note', 10)]),
      head: snapshot([use('occ', 'Note', 2)], [definition('def-lower', 'note', 10)]),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('rejects duplicate occurrence IDs in the same document, bad IDs, and oversized input', () => {
    const clean = snapshot([], []);
    expect(() =>
      compareMarkdownFootnoteBodyRetargets({
        base: clean,
        head: snapshot([use('dup', '1', 1), use('dup', '1', 2)], []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareMarkdownFootnoteBodyRetargets({
        base: clean,
        head: snapshot([use('bad\nid', '1', 1)], []),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareMarkdownFootnoteBodyRetargets({
        base: clean,
        head: snapshot([use('occ', '1', 1)], [definition('a'.repeat(257), '1', 10)]),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareMarkdownFootnoteBodyRetargets({
        base: clean,
        head: snapshot(
          Array.from({ length: 1001 }, (_, i) => use(String(i), 'x', i + 1)),
          [],
        ),
      }),
    ).toThrow('invalid normalized input');
  });

  it('sorts diagnostics deterministically by document path, head line, and occurrence ID', () => {
    const result = compareMarkdownFootnoteBodyRetargets({
      base: snapshot(
        [
          use('z', 'l1', 1, 'docs/b.md'),
          use('b', 'l1', 1, 'docs/a.md'),
          use('a', 'l1', 1, 'docs/a.md'),
        ],
        [definition('d1', 'l1', 10, 'docs/b.md'), definition('d1', 'l1', 10, 'docs/a.md')],
      ),
      head: snapshot(
        [
          use('z', 'l1', 2, 'docs/b.md'),
          use('b', 'l1', 5, 'docs/a.md'),
          use('a', 'l1', 5, 'docs/a.md'),
        ],
        [definition('d2', 'l1', 20, 'docs/b.md'), definition('d2', 'l1', 20, 'docs/a.md')],
      ),
    });

    expect(result.diagnostics.map((d) => [d.documentPath, d.headLine, d.occurrenceId])).toEqual([
      ['docs/a.md', 5, 'a'],
      ['docs/a.md', 5, 'b'],
      ['docs/b.md', 2, 'z'],
    ]);
  });
});
