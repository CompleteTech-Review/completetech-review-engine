import { describe, expect, it } from 'vitest';
import { findNewlyAmbiguousMarkdownReferences } from '../src/doc-duplicate-reference-labels.js';

const use = (label: string, line: number, documentPath = 'docs/readme.md') => ({
  label,
  line,
  documentPath,
});
const definition = (label: string, line: number, documentPath = 'docs/readme.md') => ({
  label,
  line,
  documentPath,
});
const revision = (
  uses: ReturnType<typeof use>[],
  definitions: ReturnType<typeof definition>[],
  complete = true,
) => ({ complete, uses, definitions });

const compare = (base: ReturnType<typeof revision>, head: ReturnType<typeof revision>) =>
  findNewlyAmbiguousMarkdownReferences({ base, head });

describe('newly ambiguous Markdown reference labels', () => {
  it('reports the head declaration lines and all retained affected uses', () => {
    expect(
      compare(
        revision([use('guide', 2), use('guide', 8)], [definition('guide', 30)]),
        revision(
          [use('guide', 2), use('guide', 8)],
          [definition('guide', 44), definition('guide', 12)],
        ),
      ).diagnostics,
    ).toEqual([
      {
        documentPath: 'docs/readme.md',
        label: 'guide',
        definitionLines: [12, 44],
        uses: [{ line: 2 }, { line: 8 }],
      },
    ]);
  });

  it('counts equivalent definitions as ambiguous and does not expose destinations', () => {
    const result = compare(
      revision([use('same', 1)], [definition('same', 5)]),
      revision([use('same', 1)], [definition('same', 7), definition('same', 9)]),
    );
    expect(result.diagnostics[0]?.definitionLines).toEqual([7, 9]);
    expect(JSON.stringify(result)).not.toContain('destination');
  });

  it('ignores unused labels and definitions with the same label in another file', () => {
    expect(
      compare(
        revision([use('kept', 1)], [definition('kept', 5)]),
        revision(
          [use('kept', 1)],
          [definition('kept', 6), definition('unused', 8), definition('kept', 9, 'docs/other.md')],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports ambiguity after the original declaration is deleted', () => {
    expect(
      compare(
        revision([use('old', 3)], [definition('old', 10)]),
        revision([use('old', 3)], [definition('old', 11), definition('old', 14)]),
      ).diagnostics[0]?.definitionLines,
    ).toEqual([11, 14]);
  });

  it('requires complete base evidence to establish prior uniqueness', () => {
    expect(
      compare(
        revision([use('x', 2)], [definition('x', 5)], false),
        revision([use('x', 2)], [definition('x', 6), definition('x', 7)]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        revision([use('x', 2)], [definition('x', 5)]),
        revision([use('x', 2)], [definition('x', 6), definition('x', 7)], false),
      ).diagnostics,
    ).toHaveLength(1);
  });

  it('does not report a newly introduced use or a use that was already unresolved', () => {
    expect(
      compare(
        revision([use('dup', 1), use('missing', 2)], [definition('dup', 8), definition('dup', 9)]),
        revision(
          [use('dup', 1), use('missing', 2), use('new', 4)],
          [
            definition('dup', 8),
            definition('dup', 9),
            definition('missing', 10),
            definition('missing', 11),
            definition('new', 12),
            definition('new', 13),
          ],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('keeps distinct labels on one source line independent', () => {
    expect(
      compare(
        revision([use('unique', 3), use('missing', 3)], [definition('unique', 8)]),
        revision(
          [use('unique', 3), use('missing', 3)],
          [
            definition('unique', 9),
            definition('unique', 10),
            definition('missing', 11),
            definition('missing', 12),
          ],
        ),
      ).diagnostics,
    ).toEqual([
      {
        documentPath: 'docs/readme.md',
        label: 'unique',
        definitionLines: [9, 10],
        uses: [{ line: 3 }],
      },
    ]);
  });

  it('is deterministic under reordered input and rejects malformed or oversized evidence', () => {
    const base = revision([use('z', 4), use('a', 3)], [definition('z', 9), definition('a', 8)]);
    const head = revision(
      [use('z', 4), use('a', 3)],
      [definition('z', 12), definition('z', 10), definition('a', 11), definition('a', 7)],
    );
    const expected = compare(base, head);
    expect(
      compare(
        revision([...base.uses].reverse(), [...base.definitions].reverse()),
        revision([...head.uses].reverse(), [...head.definitions].reverse()),
      ),
    ).toEqual(expected);
    expect(() => compare(revision([use('bad', 0)], []), revision([], []))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(revision([], []), revision(Array(1001).fill(use('x', 1)), []))).toThrow(
      'invalid normalized input',
    );
  });
});
