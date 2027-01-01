import { describe, expect, it } from 'vitest';
import { compareI18nextCycleCallers } from '../src/i18next-cycle-callers.js';

const key = (path: string[], locale = 'en', namespace = 'common') => ({
  locale,
  namespace,
  keyPath: path,
});
const edge = (from: ReturnType<typeof key>, to: ReturnType<typeof key>) => ({ from, to });
const graph = (
  keys: ReturnType<typeof key>[],
  edges: ReturnType<typeof edge>[],
  complete = true,
) => ({
  keys,
  edges,
  complete,
});

describe('offline i18next nesting cycle caller comparison', () => {
  it('reports shortest deterministic routes for retained callers through a diamond', () => {
    const caller = key(['caller']);
    const left = key(['left']);
    const right = key(['right']);
    const cycleA = key(['cycleA']);
    const cycleB = key(['cycleB']);
    const keys = [caller, left, right, cycleA, cycleB];
    const before = graph(keys, []);
    const after = graph(keys, [
      edge(caller, right),
      edge(caller, left),
      edge(right, cycleA),
      edge(left, cycleA),
      edge(cycleA, cycleB),
      edge(cycleB, cycleA),
    ]);
    const result = compareI18nextCycleCallers({ before, after });
    expect(result.exposures.map((item) => item.caller)).toEqual([caller, left, right]);
    expect(result.exposures[0]).toEqual({
      caller,
      route: [caller, left, cycleA],
      witness: [cycleA, cycleB, cycleA],
    });
  });

  it('omits callers that already reached any cycle and reports a new self-loop witness', () => {
    const caller = key(['caller']);
    const oldA = key(['oldA']);
    const oldB = key(['oldB']);
    const newcomer = key(['newcomer']);
    const newCaller = key(['newCaller']);
    const keys = [caller, oldA, oldB, newcomer, newCaller];
    const before = graph(keys, [edge(caller, oldA), edge(oldA, oldB), edge(oldB, oldA)]);
    const after = graph(keys, [
      edge(caller, oldA),
      edge(oldA, oldB),
      edge(oldB, oldA),
      edge(caller, newcomer),
      edge(newCaller, newcomer),
      edge(newcomer, newcomer),
    ]);
    expect(compareI18nextCycleCallers({ before, after }).exposures).toEqual([
      {
        caller: newCaller,
        route: [newCaller, newcomer],
        witness: [newcomer, newcomer],
      },
    ]);
  });

  it('preserves dotted segments and full locale and namespace identity', () => {
    const caller = key(['a.b'], 'fr', 'other');
    const cycle = key(['a', 'b'], 'fr', 'other');
    const otherLocale = key(['a.b'], 'en', 'other');
    const result = compareI18nextCycleCallers({
      before: graph([caller, cycle, otherLocale], []),
      after: graph([caller, cycle, otherLocale], [edge(caller, cycle), edge(cycle, cycle)]),
    });
    expect(result.exposures).toEqual([
      {
        caller,
        route: [caller, cycle],
        witness: [cycle, cycle],
      },
    ]);
  });

  it('suppresses claims when either inventory or references are uncertain', () => {
    const caller = key(['caller']);
    const cycle = key(['cycle']);
    const before = graph([caller, cycle], []);
    const after = {
      ...graph([caller, cycle], [edge(caller, cycle), edge(cycle, cycle)]),
      complete: false,
    };
    const result = compareI18nextCycleCallers({ before, after });
    expect(result.status).toBe('uncertain');
    expect(result.exposures).toEqual([]);
  });

  it('is invariant to reordered keys and edges', () => {
    const caller = key(['caller']);
    const a = key(['a']);
    const b = key(['b']);
    const keys = [caller, a, b];
    const edges = [edge(caller, b), edge(caller, a), edge(a, b), edge(b, a)];
    const before = graph(keys, []);
    const after = graph(keys, edges);
    const expected = compareI18nextCycleCallers({ before, after });
    expect(
      compareI18nextCycleCallers({
        before: graph([...keys].reverse(), []),
        after: graph([...keys].reverse(), [...edges].reverse()),
      }),
    ).toEqual(expected);
  });
});
