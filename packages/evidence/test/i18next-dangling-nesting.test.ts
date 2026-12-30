import { describe, expect, it } from 'vitest';
import { analyzeI18nextDanglingNesting } from '../src/i18next-dangling-nesting.js';

const key = (locale: string, namespace: string, keyPath: string[]) => ({
  locale,
  namespace,
  keyPath,
});
const snapshot = (keys: ReturnType<typeof key>[], completeLocales: string[] = ['en', 'fr']) => ({
  keys,
  completeLocales,
});

describe('offline i18next dangling nesting analysis', () => {
  it('reports only a removed target from a retained source and keeps namespace and path identity', () => {
    const from = key('en', 'common', ['message']);
    const removed = key('en', 'common', ['group', 'item']);
    const sameNameElsewhere = key('en', 'other', ['group', 'item']);
    const literalDot = key('en', 'common', ['group.item']);
    const result = analyzeI18nextDanglingNesting({
      base: snapshot([from, removed, sameNameElsewhere, literalDot]),
      head: snapshot([from, sameNameElsewhere, literalDot]),
      references: [
        { from, kind: 'static', candidates: [removed] },
        { from, kind: 'static', candidates: [sameNameElsewhere] },
        { from, kind: 'static', candidates: [literalDot] },
      ],
    });
    expect(result.status).toBe('checked');
    expect(result.dangling).toEqual([{ from, target: removed, candidates: [removed] }]);
  });

  it('uses the explicit candidate order and accepts a surviving fallback', () => {
    const from = key('en', 'common', ['message']);
    const primary = key('en', 'common', ['target']);
    const fallback = key('fr', 'common', ['target']);
    const result = analyzeI18nextDanglingNesting({
      base: snapshot([from, primary]),
      head: snapshot([from, fallback]),
      references: [{ from, kind: 'static', candidates: [primary, fallback] }],
    });
    expect(result).toMatchObject({ status: 'checked', uncertainty: [], dangling: [] });
  });

  it('handles multiple callers independently and sorts evidence regardless of input order', () => {
    const a = key('en', 'common', ['a']);
    const b = key('en', 'common', ['b']);
    const x = key('en', 'shared', ['x']);
    const y = key('en', 'shared', ['y']);
    const input = {
      base: snapshot([a, b, x, y]),
      head: snapshot([a, b]),
      references: [
        { from: b, kind: 'static' as const, candidates: [y] },
        { from: a, kind: 'static' as const, candidates: [x] },
      ],
    };
    const result = analyzeI18nextDanglingNesting(input);
    expect(result.dangling.map(({ from }) => from)).toEqual([a, b]);
    expect(
      analyzeI18nextDanglingNesting({ ...input, references: [...input.references].reverse() }),
    ).toEqual(result);
  });

  it('does not report a gap already present in a complete base inventory', () => {
    const from = key('en', 'common', ['message']);
    const missingBefore = key('en', 'common', ['absent']);
    const result = analyzeI18nextDanglingNesting({
      base: snapshot([from]),
      head: snapshot([from]),
      references: [{ from, kind: 'static', candidates: [missingBefore] }],
    });
    expect(result).toMatchObject({ status: 'checked', dangling: [], uncertainty: [] });
  });

  it('keeps incomplete candidate locale coverage uncertain', () => {
    const from = key('en', 'common', ['message']);
    const target = key('fr', 'common', ['target']);
    const result = analyzeI18nextDanglingNesting({
      base: snapshot([from, target]),
      head: snapshot([from], ['en']),
      references: [{ from, kind: 'static', candidates: [target] }],
    });
    expect(result).toMatchObject({
      status: 'uncertain',
      uncertainty: ['incomplete-inventory'],
      dangling: [],
    });
  });

  it('preserves dynamic references as unknown and bounds candidates', () => {
    const from = key('en', 'common', ['message']);
    const dynamic = analyzeI18nextDanglingNesting({
      base: snapshot([from]),
      head: snapshot([from]),
      references: [{ from, kind: 'dynamic' }],
    });
    expect(dynamic).toMatchObject({
      status: 'uncertain',
      uncertainty: ['dynamic-reference'],
      dangling: [],
    });
    expect(() =>
      analyzeI18nextDanglingNesting({
        base: snapshot([from]),
        head: snapshot([from]),
        references: [
          {
            from,
            kind: 'static',
            candidates: Array.from({ length: 33 }, (_, i) => key('en', 'common', [`k${i}`])),
          },
        ],
      }),
    ).toThrow('resource limit');
  });
});
