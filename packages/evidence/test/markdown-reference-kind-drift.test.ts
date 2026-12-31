import { describe, expect, it } from 'vitest';
import { compareMarkdownReferenceKinds } from '../src/markdown-reference-kind-drift.js';

const use = (
  label: string,
  kind: 'image' | 'link',
  line: number,
  documentPath = 'docs/page.md',
) => ({
  documentPath,
  line,
  label,
  kind,
});
const definition = (
  label: string,
  destination: string,
  line = 20,
  documentPath = 'docs/page.md',
) => ({
  documentPath,
  line,
  label,
  destination,
});
const revision = (
  uses: ReturnType<typeof use>[],
  definitions: ReturnType<typeof definition>[],
  complete = true,
) => ({
  complete,
  uses,
  definitions,
});

describe('Markdown reference use kind drift', () => {
  it('finds one changed use of a reused definition and includes both source locations', () => {
    const result = compareMarkdownReferenceKinds({
      before: revision(
        [use('shared', 'image', 4), use('shared', 'link', 8)],
        [definition('shared', 'assets/plot.png')],
      ),
      after: revision(
        [use('shared', 'image', 5), use('shared', 'image', 11)],
        [definition('shared', 'assets/plot.png')],
      ),
    });
    expect(result.findings).toEqual([
      {
        code: 'reference-kind-changed',
        documentPath: 'docs/page.md',
        destination: 'docs/assets/plot.png',
        before: { kind: 'link', line: 8 },
        after: { kind: 'image', line: 11 },
      },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('pairs moved occurrences by normalized destination and occurrence order', () => {
    const result = compareMarkdownReferenceKinds({
      before: revision(
        [use('old label', 'image', 2), use('old label', 'link', 7)],
        [definition('old label', 'img/../assets/a.png')],
      ),
      after: revision(
        [use('new label', 'image', 40), use('new label', 'image', 80)],
        [definition('new label', 'assets/a.png')],
      ),
    });
    expect(result.findings).toEqual([
      {
        code: 'reference-kind-changed',
        documentPath: 'docs/page.md',
        destination: 'docs/assets/a.png',
        before: { kind: 'link', line: 7 },
        after: { kind: 'image', line: 80 },
      },
    ]);
  });

  it('does not compare ambiguous, unresolved, or destination-retargeted uses', () => {
    const before = revision(
      [use('ambiguous', 'link', 1), use('missing', 'link', 2), use('retarget', 'link', 3)],
      [
        definition('ambiguous', 'a.png'),
        definition('ambiguous', 'a.png'),
        definition('retarget', 'old.png'),
      ],
    );
    const after = revision(
      [use('ambiguous', 'image', 1), use('missing', 'image', 2), use('retarget', 'image', 3)],
      [
        definition('ambiguous', 'a.png'),
        definition('ambiguous', 'a.png'),
        definition('retarget', 'new.png'),
      ],
    );
    expect(compareMarkdownReferenceKinds({ before, after }).findings).toEqual([]);
  });

  it('returns stable diagnostics independent of input order', () => {
    const first = revision(
      [use('b', 'link', 8), use('a', 'link', 2)],
      [definition('b', 'b.png'), definition('a', 'a.png')],
    );
    const second = revision(
      [use('b', 'image', 18), use('a', 'image', 12)],
      [definition('b', 'b.png'), definition('a', 'a.png')],
    );
    const result = compareMarkdownReferenceKinds({ before: first, after: second });
    expect(
      compareMarkdownReferenceKinds({
        before: revision([...first.uses].reverse(), [...first.definitions].reverse()),
        after: revision([...second.uses].reverse(), [...second.definitions].reverse()),
      }),
    ).toEqual(result);
    expect(result.findings.map((finding) => finding.destination)).toEqual([
      'docs/a.png',
      'docs/b.png',
    ]);
  });

  it('rejects malformed, incomplete-shaped, and oversized inputs', () => {
    const valid = revision([use('x', 'link', 1)], [definition('x', 'x.png')]);
    const cases = [
      { before: { ...valid, complete: 'yes' }, after: valid },
      { before: revision([{ ...use('x', 'link', 0) }], valid.definitions), after: valid },
      {
        before: revision([{ ...use('x', 'unknown' as 'link', 1) }], valid.definitions),
        after: valid,
      },
      {
        before: revision(valid.uses, [{ ...valid.definitions[0]!, destination: '../../outside' }]),
        after: valid,
      },
      { before: revision(Array(1001).fill(use('x', 'link', 1)), valid.definitions), after: valid },
    ];
    for (const input of cases) {
      expect(() => compareMarkdownReferenceKinds(input as never)).toThrow(
        'invalid normalized input',
      );
    }
  });

  it('marks non-matches inconclusive when either revision is incomplete', () => {
    const result = compareMarkdownReferenceKinds({
      before: revision([use('missing', 'link', 1)], [], false),
      after: revision([use('missing', 'image', 2)], [], false),
    });
    expect(result.findings).toEqual([]);
    expect(result.evidenceLevel).toBe('static_tool');
  });
});
