/** Compares static i18next graphs for retained keys newly able to reach a cycle. */
export const I18NEXT_CYCLE_CALLERS_VERSION = '1.0.0';

import {
  analyzeI18nextNestingCycles,
  type I18nextNestingCycleInput,
  type I18nextResourceKey,
} from './i18next-nesting-cycles.js';

const MAX_EXPOSURES = 1_000;
const MAX_EMITTED_PATH_KEYS = 64;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const id = (key: I18nextResourceKey): string =>
  JSON.stringify([key.locale, key.namespace, key.keyPath]);

export interface I18nextCycleCallerExposure {
  /** Retained non-cycle key that newly reaches a cycle. */
  readonly caller: I18nextResourceKey;
  /** Shortest route from caller to a key in the cycle. */
  readonly route: readonly I18nextResourceKey[];
  /** Closed deterministic cycle witness beginning at the route's final key. */
  readonly witness: readonly I18nextResourceKey[];
}

export interface I18nextCycleCallerComparison {
  readonly validatorVersion: typeof I18NEXT_CYCLE_CALLERS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'uncertain';
  readonly uncertainty: readonly string[];
  readonly exposures: readonly I18nextCycleCallerExposure[];
}

function graph(input: I18nextNestingCycleInput): {
  keys: Map<string, I18nextResourceKey>;
  edges: Map<string, string[]>;
} {
  const keys = new Map(input.keys.map((key) => [id(key), key]));
  const edges = new Map([...keys.keys()].map((key) => [key, [] as string[]]));
  for (const edge of input.edges) {
    if (edge.kind === 'dynamic') continue;
    const from = id(edge.from);
    const to = id(edge.to);
    if (keys.has(from) && keys.has(to)) edges.get(from)!.push(to);
  }
  for (const targets of edges.values()) targets.sort(cmp);
  return { keys, edges };
}

function distancesTo(graphEdges: Map<string, string[]>, starts: Set<string>): Map<string, number> {
  const reverse = new Map([...graphEdges.keys()].map((key) => [key, [] as string[]]));
  for (const [from, targets] of graphEdges) for (const to of targets) reverse.get(to)!.push(from);
  for (const sources of reverse.values()) sources.sort(cmp);
  const distance = new Map([...starts].map((key) => [key, 0]));
  const queue = [...starts].sort(cmp);
  for (let i = 0; i < queue.length; i++)
    for (const source of reverse.get(queue[i]!)!)
      if (!distance.has(source)) {
        distance.set(source, distance.get(queue[i]!)! + 1);
        queue.push(source);
      }
  return distance;
}

export function compareI18nextCycleCallers(input: {
  readonly before: I18nextNestingCycleInput;
  readonly after: I18nextNestingCycleInput;
}): I18nextCycleCallerComparison {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const beforeResult = analyzeI18nextNestingCycles(input.before);
  const afterResult = analyzeI18nextNestingCycles(input.after);
  const uncertainty = [...new Set([...beforeResult.uncertainty, ...afterResult.uncertainty])].sort(
    cmp,
  );
  if (uncertainty.length)
    return {
      validatorVersion: I18NEXT_CYCLE_CALLERS_VERSION,
      evidenceLevel: 'static_tool',
      status: 'uncertain',
      uncertainty,
      exposures: [],
    };

  const before = graph(input.before);
  const after = graph(input.after);
  const beforeCycles = new Set(beforeResult.cycles.flatMap((cycle) => cycle.keys.map(id)));
  const afterCycles = afterResult.cycles;
  const afterCycleIds = new Set(afterCycles.flatMap((cycle) => cycle.keys.map(id)));
  const couldReachBefore = distancesTo(before.edges, beforeCycles);
  const reachesAfter = distancesTo(after.edges, afterCycleIds);
  const cycleByKey = new Map<string, (typeof afterCycles)[number]>();
  for (const cycle of afterCycles) for (const key of cycle.keys) cycleByKey.set(id(key), cycle);

  const candidates = [...reachesAfter.keys()]
    .filter(
      (key) =>
        after.keys.has(key) &&
        before.keys.has(key) &&
        !afterCycleIds.has(key) &&
        !couldReachBefore.has(key),
    )
    .sort(cmp);
  if (candidates.length > MAX_EXPOSURES) throw new Error('resource limit');
  const exposures: I18nextCycleCallerExposure[] = [];
  for (const caller of candidates) {
    const shortest = reachesAfter.get(caller)!;
    let current = caller;
    const route = [current];
    while (!afterCycleIds.has(current)) {
      current = after.edges
        .get(current)!
        .filter((to) => reachesAfter.get(to) === reachesAfter.get(current)! - 1)
        .sort(cmp)[0]!;
      route.push(current);
    }
    if (route.length > MAX_EMITTED_PATH_KEYS || shortest >= MAX_EMITTED_PATH_KEYS)
      throw new Error('resource limit');
    const cycle = cycleByKey.get(current)!;
    const witness = cycle.witness;
    const start = witness.findIndex((key) => id(key) === current);
    const rotated = [...witness.slice(start, -1), ...witness.slice(0, start), witness[start]!];
    exposures.push({
      caller: after.keys.get(caller)!,
      route: route.map((key) => after.keys.get(key)!),
      witness: rotated,
    });
  }
  return {
    validatorVersion: I18NEXT_CYCLE_CALLERS_VERSION,
    evidenceLevel: 'static_tool',
    status: 'checked',
    uncertainty: [],
    exposures,
  };
}
