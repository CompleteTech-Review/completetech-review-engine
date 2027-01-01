import { describe, expect, it } from 'vitest';
import { compareDocRelativeImageFragments } from '../src/doc-relative-image-fragments.js';

const use = (occurrenceId: string, destination: string, line = 4) => ({
  occurrenceId,
  sourcePath: 'docs/guide/page.md',
  line,
  destination,
});
const index = (path: string, ids: string[], complete = true) => ({ path, ids, complete });
const snapshot = (uses: ReturnType<typeof use>[], svgIndexes: ReturnType<typeof index>[]) => ({
  uses,
  svgIndexes,
});
const compare = (base: ReturnType<typeof snapshot>, head: ReturnType<typeof snapshot>) =>
  compareDocRelativeImageFragments({ base, head });

describe('documentation relative image fragments', () => {
  it('finds removed targets from inline and reference style extracted uses', () => {
    const result = compare(
      snapshot(
        [use('inline', 'images/icons.svg#Arrow'), use('reference', 'images/icons.svg#Badge')],
        [index('docs/guide/images/icons.svg', ['Arrow', 'Badge'])],
      ),
      snapshot(
        [
          use('inline', 'images/icons.svg#Arrow', 10),
          use('reference', 'images/icons.svg#Badge', 12),
        ],
        [index('docs/guide/images/icons.svg', ['Arrow'])],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        status: 'new',
        code: 'missing-target',
        occurrenceId: 'reference',
        sourcePath: 'docs/guide/page.md',
        line: 12,
      },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('resolves the same relative SVG from each document and preserves ID case', () => {
    const result = compare(
      snapshot(
        [
          use('a', '../assets/shape.svg#View'),
          { ...use('b', '../assets/shape.svg#view'), sourcePath: 'docs/other/page.md' },
        ],
        [index('docs/assets/shape.svg', ['View', 'view'])],
      ),
      snapshot(
        [
          use('a', '../assets/shape.svg#View'),
          { ...use('b', '../assets/shape.svg#view'), sourcePath: 'docs/other/page.md' },
        ],
        [index('docs/assets/shape.svg', ['View'])],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        status: 'new',
        code: 'missing-target',
        occurrenceId: 'b',
        sourcePath: 'docs/other/page.md',
        line: 4,
      },
    ]);
  });

  it('decodes a fragment once and treats changed, duplicate, and incomplete indexes safely', () => {
    const result = compare(
      snapshot(
        [
          use('encoded', 'icons.svg#A%2520B'),
          use('duplicate', 'icons.svg#Twin'),
          use('unknown', 'icons.svg#Later'),
        ],
        [index('docs/guide/icons.svg', ['A%20B', 'Twin', 'Twin', 'Later'])],
      ),
      snapshot(
        [
          use('encoded', 'icons.svg#A%2520B'),
          use('duplicate', 'icons.svg#Twin'),
          use('unknown', 'icons.svg#Later'),
        ],
        [index('docs/guide/icons.svg', ['A%20B', 'Twin', 'Twin'])],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        status: 'inconclusive',
        code: 'duplicate-id',
        occurrenceId: 'duplicate',
        sourcePath: 'docs/guide/page.md',
        line: 4,
      },
      {
        status: 'new',
        code: 'missing-target',
        occurrenceId: 'unknown',
        sourcePath: 'docs/guide/page.md',
        line: 4,
      },
    ]);
  });

  it('keeps a new missing target inconclusive when the base index was incomplete', () => {
    expect(
      compare(
        snapshot([use('x', 'icons.svg#Gone')], [index('docs/guide/icons.svg', [], false)]),
        snapshot([use('x', 'icons.svg#Gone')], [index('docs/guide/icons.svg', [])]),
      ).diagnostics,
    ).toMatchObject([{ status: 'inconclusive', code: 'missing-target' }]);
  });

  it('ignores plain, remote, and SVG view specification URLs', () => {
    const references = [
      use('plain', 'icons.svg'),
      use('remote', 'https://example.test/icons.svg#Gone'),
      use('view', 'icons.svg#svgView(viewBox(0,0,10,10))'),
    ];
    expect(
      compare(
        snapshot(references, [index('docs/guide/icons.svg', [])]),
        snapshot(references, [index('docs/guide/icons.svg', [])]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('sorts deterministically, omits destinations, and rejects malformed or oversized inputs', () => {
    const base = snapshot([], []);
    const head = snapshot(
      [use('z', 'icons.svg#z'), use('a', 'icons.svg#secret', 9)],
      [index('docs/guide/icons.svg', [])],
    );
    const result = compare(base, head);
    expect(result).toEqual(compare(base, head));
    expect(result.diagnostics.map(({ occurrenceId }) => occurrenceId)).toEqual(['a', 'z']);
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(() =>
      compare(base, snapshot([use('same', 'x.svg#y'), use('same', 'z.svg#y')], [])),
    ).toThrow('invalid normalized input');
    expect(() => compare(base, snapshot([use('x', 'x.svg#y', 0)], []))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(base, snapshot([], [index('../escape.svg', [])]))).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(base, snapshot(Array(1001).fill(use('x', 'x.svg#y')), []))).toThrow(
      'invalid normalized input',
    );
  });
});
