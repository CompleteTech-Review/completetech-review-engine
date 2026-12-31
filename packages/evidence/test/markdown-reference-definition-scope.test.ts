import { describe, expect, it } from 'vitest';
import { compareMarkdownReferenceDefinitionScope } from '../src/markdown-reference-definition-scope.js';

const use = (
  occurrenceId: string,
  label: string,
  line: number,
  fragmentId: string,
  documentPath = 'out/a.md',
) => ({ occurrenceId, label, line, fragmentId, documentPath });
const definition = (
  label: string,
  destination: string,
  line: number,
  fragmentId: string,
  documentPath = 'out/a.md',
) => ({ label, destination, line, fragmentId, documentPath });
const fragment = (
  id: string,
  name: string,
  uses: ReturnType<typeof use>[] = [],
  definitions: ReturnType<typeof definition>[] = [],
) => ({ id, name, uses, definitions });
const compare = (
  fragments: ReturnType<typeof fragment>[],
  beforeOrder?: readonly string[],
  afterOrder?: readonly string[],
) =>
  compareMarkdownReferenceDefinitionScope({
    fragments,
    ...(beforeOrder ? { beforeOrder } : {}),
    ...(afterOrder ? { afterOrder } : {}),
  });

describe('Markdown reference definition assembly scope', () => {
  it('reports a retained use whose first definition changes destination after reordering', () => {
    const result = compare(
      [
        fragment(
          'a',
          'shared',
          [use('u1', 'guide', 3, 'a')],
          [definition('guide', '/one#x', 8, 'a')],
        ),
        fragment('b', 'shared', [], [definition('guide', '/two#x', 4, 'b')]),
      ],
      ['a', 'b'],
      ['b', 'a'],
    );
    expect(result.retargets).toEqual([
      {
        use: {
          occurrenceId: 'u1',
          documentPath: 'out/a.md',
          line: 3,
          label: 'guide',
          fragmentId: 'a',
        },
        beforeDefinition: {
          fragmentId: 'a',
          documentPath: 'out/a.md',
          line: 8,
          destination: '/one#x',
        },
        afterDefinition: {
          fragmentId: 'b',
          documentPath: 'out/a.md',
          line: 4,
          destination: '/two#x',
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores equal destinations and scopes reused labels by output document', () => {
    const result = compare(
      [
        fragment('use-a', 'repeat', [use('ua', 'same', 2, 'use-a')]),
        fragment('use-b', 'repeat', [use('ub', 'same', 2, 'use-b', 'out/b.md')]),
        fragment(
          'left',
          'left',
          [],
          [
            definition('same', '/shared', 5, 'left'),
            definition('same', '/a', 6, 'left', 'out/b.md'),
          ],
        ),
        fragment(
          'right',
          'right',
          [],
          [
            definition('same', '/shared', 7, 'right'),
            definition('same', '/b', 8, 'right', 'out/b.md'),
          ],
        ),
      ],
      ['use-a', 'use-b', 'left', 'right'],
      ['use-a', 'use-b', 'right', 'left'],
    );
    expect(result.retargets).toEqual([
      expect.objectContaining({ use: expect.objectContaining({ occurrenceId: 'ub' }) }),
    ]);
  });

  it('retains only occurrences present in both assemblies and handles repeated fragment names', () => {
    const result = compare(
      [
        fragment(
          'first',
          'same',
          [use('retained', 'x', 1, 'first')],
          [definition('x', 'one', 3, 'first')],
        ),
        fragment('second', 'same', [], [definition('x', 'two', 5, 'second')]),
      ],
      ['first', 'second'],
      ['second', 'first'],
    );
    expect(result.retargets.map((item) => item.use.occurrenceId)).toEqual(['retained']);
  });

  it('returns no claims when either assembly order is missing or incomplete', () => {
    const fragments = [
      fragment('a', 'a', [use('u', 'x', 1, 'a')], [definition('x', 'one', 2, 'a')]),
      fragment('b', 'b', [], [definition('x', 'two', 3, 'b')]),
    ];
    for (const orders of [
      [['a', 'b'], undefined],
      [['a'], ['b', 'a']],
      [['a', 'b'], ['a']],
    ] as const) {
      expect(compare(fragments, orders[0], orders[1])).toMatchObject({
        retargets: [],
        complete: false,
      });
    }
  });

  it('rejects malformed, duplicate and oversized inputs at exact limits', () => {
    expect(() => compare([fragment('a', 'a', [use('u', 'x', 0, 'a')])], ['a'], ['a'])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([fragment('a', 'a'), fragment('a', 'b')], ['a'], ['a'])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare([fragment('a', 'a')], ['a', 'a'], ['a'])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(
        Array.from({ length: 1001 }, (_, i) => fragment(`f${i}`, 'f')),
        [],
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(
      compare(
        [fragment('a', 'a', [use('u', 'x', 1, 'a')], [definition('x', 'd', 2, 'a')])],
        ['a'],
        ['a'],
      ).retargets,
    ).toEqual([]);
  });

  it('accepts the exact 1000-record inventory ceiling', () => {
    const uses = Array.from({ length: 1000 }, (_, index) =>
      use(`u${index}`, 'unresolved', index + 1, 'a'),
    );
    expect(compare([fragment('a', 'a', uses)], ['a'], ['a']).complete).toBe(true);
  });

  it('is deterministic under input inventory permutations', () => {
    const fragments = [
      fragment('a', 'a', [use('u', 'x', 1, 'a')], [definition('x', 'a', 2, 'a')]),
      fragment('b', 'b', [], [definition('x', 'b', 3, 'b')]),
    ];
    expect(compare(fragments, ['a', 'b'], ['b', 'a'])).toEqual(
      compare([...fragments].reverse(), ['a', 'b'], ['b', 'a']),
    );
  });
});
