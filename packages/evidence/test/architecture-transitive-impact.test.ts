import { describe, expect, it } from 'vitest';
import { compareArchitectureTransitiveImpact } from '../src/architecture-transitive-impact.js';

const graph = (entries: Record<string, string[]>) =>
  Object.entries(entries).map(([module, imports]) => ({ module, imports }));
const compare = (
  base: Record<string, string[]>,
  head: Record<string, string[]>,
  target = 'target',
) => compareArchitectureTransitiveImpact({ target, base: graph(base), head: graph(head) });

describe('offline architecture transitive impact', () => {
  it('reports only newly reachable existing callers with shortest deterministic chains', () => {
    const result = compare(
      { target: [], a: [], b: [], caller: ['b'], unchanged: ['target'], removed: ['target'] },
      {
        target: [],
        a: ['target'],
        b: ['target'],
        caller: ['a', 'b'],
        unchanged: ['target'],
        removed: [],
        newModule: ['target'],
      },
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      target: 'target',
      dependencies: [
        { module: 'a', kind: 'direct', chain: ['a', 'target'] },
        { module: 'b', kind: 'direct', chain: ['b', 'target'] },
        { module: 'caller', kind: 'indirect', chain: ['caller', 'a', 'target'] },
      ],
    });
  });

  it('does not repeat nodes through cycles and excludes the selected target', () => {
    expect(compare({ target: [], a: [] }, { target: ['a'], a: ['target'] }).dependencies).toEqual([
      { module: 'a', kind: 'direct', chain: ['a', 'target'] },
    ]);
  });

  it('is stable under reordered records and edges and does not mutate inputs', () => {
    const input = {
      target: 'target',
      base: graph({ target: [], a: [], b: [] }),
      head: graph({ target: [], a: ['target'], b: ['target'] }),
    };
    const before = structuredClone(input);
    const expected = compareArchitectureTransitiveImpact(input);
    expect(
      compareArchitectureTransitiveImpact({
        target: input.target,
        base: [...input.base].reverse(),
        head: [...input.head]
          .reverse()
          .map((record) => ({ ...record, imports: [...record.imports].reverse() })),
      }),
    ).toEqual(expected);
    expect(input).toEqual(before);
  });

  it('rejects ambiguous identities, missing endpoints, incomplete inputs and an absent target', () => {
    const invalidInputs = [
      {
        target: 'target',
        base: graph({ target: [], a: [] }),
        head: graph({ target: [], a: ['missing'] }),
      },
      {
        target: 'target',
        base: graph({ target: [], a: [] }),
        head: [...graph({ target: [], a: [] }), { module: 'a', imports: [] }],
      },
      {
        target: 'target',
        base: graph({ target: [], a: [] }),
        head: graph({ target: [], '../a': [] }),
      },
      { target: 'absent', base: graph({ target: [], a: [] }), head: graph({ target: [], a: [] }) },
      { target: 'target', base: new Array(1), head: graph({ target: [], a: [] }) },
    ];
    for (const input of invalidInputs)
      expect(() => compareArchitectureTransitiveImpact(input as never)).toThrow(
        'invalid normalized input',
      );
  });
});
