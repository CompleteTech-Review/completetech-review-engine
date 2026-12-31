import { describe, expect, it } from 'vitest';
import { compareMarkdownFootnoteCycles } from '../src/markdown-footnote-cycles.js';

const use = (
  id: string,
  label: string,
  line: number,
  documentPath = 'docs/readme.md',
  owner?: { documentPath: string; label: string },
) => ({
  occurrenceId: id,
  label,
  line,
  documentPath,
  ...(owner ? { owner } : {}),
});
const definition = (label: string, line: number, documentPath = 'docs/readme.md') => ({
  label,
  line,
  documentPath,
});
const normalizeLabel = (label: string) => label.trim().toLocaleLowerCase('en-US');
const snapshot = (
  uses: ReturnType<typeof use>[],
  definitions: ReturnType<typeof definition>[],
  complete = true,
) => ({ complete, uses, definitions });
const compare = (base: ReturnType<typeof snapshot>, head: ReturnType<typeof snapshot>) =>
  compareMarkdownFootnoteCycles({ base, head });

describe('Markdown footnote cycle regressions', () => {
  it('reports a self-reference reachable from a body reference with a source-line witness', () => {
    const result = compare(
      snapshot([use('body', 'note', 2)], [definition('note', 10)]),
      snapshot(
        [
          use('body', 'note', 2),
          use('self', 'note', 12, 'docs/readme.md', {
            documentPath: 'docs/readme.md',
            label: 'note',
          }),
        ],
        [definition('note', 10)],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'new-reachable-cycle',
        occurrenceId: 'body',
        documentPath: 'docs/readme.md',
        line: 2,
        witness: [{ label: 'note', line: 12 }],
      },
    ]);
  });

  it('reports an indirect cycle but ignores an unused cyclic definition', () => {
    const result = compare(
      snapshot([], []),
      snapshot(
        [
          use('body', 'a', 3),
          use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
          use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
          use('unused-loop', 'unused', 31, 'docs/readme.md', {
            documentPath: 'docs/readme.md',
            label: 'unused',
          }),
        ],
        [definition('a', 10), definition('b', 20), definition('unused', 30)],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'new-reachable-cycle',
        occurrenceId: 'body',
        documentPath: 'docs/readme.md',
        line: 3,
        witness: [
          { label: 'b', line: 11 },
          { label: 'a', line: 21 },
        ],
      },
    ]);
  });

  it('does not flag shared acyclic definitions and honors caller-normalized label casing', () => {
    const result = compare(
      snapshot([], []),
      snapshot(
        [
          use('body-a', 'note', 2),
          use('body-b', 'note', 3),
          use('shared', 'tail', 12, 'docs/readme.md', {
            documentPath: 'docs/readme.md',
            label: 'note',
          }),
        ],
        [definition('note', 10), definition('tail', 20)],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    const normalized = compare(
      snapshot([], []),
      snapshot(
        [
          use('body', normalizeLabel('NOTE'), 2),
          use('edge', normalizeLabel('TAIL'), 12, 'docs/readme.md', {
            documentPath: 'docs/readme.md',
            label: normalizeLabel('Note'),
          }),
          use('back', normalizeLabel('note'), 22, 'docs/readme.md', {
            documentPath: 'docs/readme.md',
            label: normalizeLabel('Tail'),
          }),
        ],
        [definition('note', 10), definition('tail', 20)],
      ),
    );
    expect(normalized.diagnostics).toHaveLength(1);
  });

  it('keeps matching labels in different documents separate and ignores unresolved or duplicate targets', () => {
    const result = compare(
      snapshot([], []),
      snapshot(
        [
          use('body', 'note', 2),
          use('cross', 'loop', 12, 'docs/other.md', {
            documentPath: 'docs/readme.md',
            label: 'note',
          }),
          use('duplicate-edge', 'dup', 14, 'docs/readme.md', {
            documentPath: 'docs/readme.md',
            label: 'dup',
          }),
        ],
        [
          definition('note', 10),
          definition('loop', 20, 'docs/other.md'),
          definition('dup', 30),
          definition('dup', 31),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('does not claim a newly reachable cycle when either inventory is incomplete', () => {
    const cyclic = snapshot(
      [
        use('body', 'note', 2),
        use('self', 'note', 12, 'docs/readme.md', {
          documentPath: 'docs/readme.md',
          label: 'note',
        }),
      ],
      [definition('note', 10)],
    );
    expect(compare(snapshot([], [], false), cyclic).diagnostics).toEqual([]);
    expect(compare(snapshot([], []), { ...cyclic, complete: false }).diagnostics).toEqual([]);
  });
});
