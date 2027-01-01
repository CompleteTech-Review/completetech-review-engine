/** Finds cycles in caller-resolved i18next locale fallback graphs. */
export const LOCALE_FALLBACK_CYCLES_VERSION = '1.0.0';

export const LOCALE_FALLBACK_CYCLE_LIMITS = {
  maxLocales: 5_000,
  maxDestinations: 20_000,
  maxRequestedLocales: 5_000,
  maxLocaleLength: 128,
  maxFileLength: 1_024,
  maxTotalCharacters: 1_000_000,
} as const;

export interface LocaleFallbackLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export type LocaleFallbackOutgoing =
  | { readonly status: 'complete'; readonly destinations: readonly string[] }
  | { readonly status: 'unknown' }
  | { readonly status: 'terminal' };

export interface LocaleFallbackConfiguration {
  readonly locale: string;
  readonly location: LocaleFallbackLocation;
  /** Omission means configuration is missing and therefore unknown. */
  readonly outgoing?: LocaleFallbackOutgoing;
}

export interface LocaleFallbackCycleInput {
  readonly configurations: readonly LocaleFallbackConfiguration[];
  readonly requestedLocales: readonly string[];
}

export interface LocaleFallbackCycle {
  readonly locales: readonly string[];
  /** Closed path. Destination order follows the caller-declared fallback order. */
  readonly witness: readonly string[];
  readonly locations: readonly LocaleFallbackLocation[];
  readonly requestedLocales: readonly string[];
}

export interface LocaleFallbackDiagnostic {
  readonly code: 'unknown-fallback-configuration' | 'missing-fallback-destination';
  readonly locale: string;
  readonly destination?: string;
  readonly location: LocaleFallbackLocation;
}

export interface LocaleFallbackCycleResult {
  readonly validatorVersion: typeof LOCALE_FALLBACK_CYCLES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly cycles: readonly LocaleFallbackCycle[];
  readonly diagnostics: readonly LocaleFallbackDiagnostic[];
}

type Graph = Map<string, string[]>;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    !Object.getOwnPropertySymbols(value).length
  );
}

function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let index = 0; index < value.length; index++)
    if (!Object.hasOwn(value, index)) throw new Error('invalid input');
}

function stronglyConnected(graph: Graph): string[][] {
  const visited = new Set<string>();
  const finished: string[] = [];
  for (const root of graph.keys()) {
    if (visited.has(root)) continue;
    visited.add(root);
    const stack: Array<{ node: string; next: number }> = [{ node: root, next: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      const targets = graph.get(frame.node)!;
      if (frame.next < targets.length) {
        const target = targets[frame.next++]!;
        if (!visited.has(target)) {
          visited.add(target);
          stack.push({ node: target, next: 0 });
        }
      } else {
        finished.push(frame.node);
        stack.pop();
      }
    }
  }
  const reverse: Graph = new Map([...graph.keys()].map((node) => [node, []]));
  for (const [from, targets] of graph) for (const to of targets) reverse.get(to)!.push(from);
  for (const targets of reverse.values()) targets.sort(cmp);
  const assigned = new Set<string>();
  const components: string[][] = [];
  for (const root of finished.reverse()) {
    if (assigned.has(root)) continue;
    const component: string[] = [];
    const stack = [root];
    assigned.add(root);
    while (stack.length) {
      const node = stack.pop()!;
      component.push(node);
      for (const target of reverse.get(node)!)
        if (!assigned.has(target)) {
          assigned.add(target);
          stack.push(target);
        }
    }
    components.push(component.sort(cmp));
  }
  return components.sort((a, b) => cmp(a[0]!, b[0]!));
}

function witness(graph: Graph, component: readonly string[]): string[] {
  const start = component[0]!;
  const allowed = new Set(component);
  for (const next of graph.get(start)!) {
    if (!allowed.has(next)) continue;
    if (next === start) return [start, start];
    const queue = [next];
    const previous = new Map<string, string | null>([[next, null]]);
    for (let cursor = 0; cursor < queue.length && !previous.has(start); cursor++) {
      for (const target of graph.get(queue[cursor]!)!)
        if (allowed.has(target) && !previous.has(target)) {
          previous.set(target, queue[cursor]!);
          queue.push(target);
        }
    }
    if (previous.has(start)) {
      const path = [start];
      while (path[0] !== next) path.unshift(previous.get(path[0]!)!);
      return [start, ...path];
    }
  }
  throw new Error('invalid graph');
}

export function analyzeLocaleFallbackCycles(
  input: LocaleFallbackCycleInput,
): LocaleFallbackCycleResult {
  if (!plain(input)) throw new Error('invalid input');
  dense(input.configurations);
  dense(input.requestedLocales);
  if (
    input.configurations.length > LOCALE_FALLBACK_CYCLE_LIMITS.maxLocales ||
    input.requestedLocales.length > LOCALE_FALLBACK_CYCLE_LIMITS.maxRequestedLocales
  )
    throw new Error('resource limit');
  let characters = 0;
  const configurations = new Map<string, LocaleFallbackConfiguration>();
  let destinationCount = 0;
  for (const raw of input.configurations) {
    if (!plain(raw) || !plain(raw.location)) throw new Error('invalid input');
    const { locale, location, outgoing } = raw;
    if (
      typeof locale !== 'string' ||
      !locale.trim() ||
      locale.length > LOCALE_FALLBACK_CYCLE_LIMITS.maxLocaleLength ||
      typeof location.file !== 'string' ||
      !location.file.trim() ||
      location.file.length > LOCALE_FALLBACK_CYCLE_LIMITS.maxFileLength ||
      !Number.isSafeInteger(location.line) ||
      location.line < 1 ||
      !Number.isSafeInteger(location.column) ||
      location.column < 1
    )
      throw new Error('invalid input');
    characters += locale.length + location.file.length;
    if (characters > LOCALE_FALLBACK_CYCLE_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    if (configurations.has(locale)) throw new Error('duplicate locale');
    if (outgoing !== undefined && !plain(outgoing)) throw new Error('invalid input');
    if (outgoing?.status === 'complete') {
      dense(outgoing.destinations);
      destinationCount += outgoing.destinations.length;
      if (destinationCount > LOCALE_FALLBACK_CYCLE_LIMITS.maxDestinations)
        throw new Error('resource limit');
    } else if (
      outgoing !== undefined &&
      outgoing.status !== 'unknown' &&
      outgoing.status !== 'terminal'
    )
      throw new Error('invalid input');
    configurations.set(locale, {
      locale,
      location: { ...location },
      ...(outgoing === undefined ? {} : { outgoing }),
    });
  }
  const requested = new Set<string>();
  for (const locale of input.requestedLocales) {
    if (
      typeof locale !== 'string' ||
      !locale.trim() ||
      locale.length > LOCALE_FALLBACK_CYCLE_LIMITS.maxLocaleLength
    )
      throw new Error('invalid input');
    characters += locale.length;
    if (characters > LOCALE_FALLBACK_CYCLE_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    requested.add(locale);
  }
  const graph: Graph = new Map([...configurations.keys()].sort(cmp).map((locale) => [locale, []]));
  const diagnostics: LocaleFallbackDiagnostic[] = [];
  for (const [locale, configuration] of configurations) {
    const outgoing = configuration.outgoing;
    if (!outgoing || outgoing.status === 'unknown') {
      diagnostics.push({
        code: 'unknown-fallback-configuration',
        locale,
        location: configuration.location,
      });
      continue;
    }
    if (outgoing.status === 'terminal') continue;
    const seen = new Set<string>();
    for (const destination of outgoing.destinations) {
      if (
        typeof destination !== 'string' ||
        !destination.trim() ||
        destination.length > LOCALE_FALLBACK_CYCLE_LIMITS.maxLocaleLength
      )
        throw new Error('invalid input');
      characters += destination.length;
      if (characters > LOCALE_FALLBACK_CYCLE_LIMITS.maxTotalCharacters)
        throw new Error('resource limit');
      if (seen.has(destination)) continue;
      seen.add(destination);
      if (!configurations.has(destination))
        diagnostics.push({
          code: 'missing-fallback-destination',
          locale,
          destination,
          location: configuration.location,
        });
      else graph.get(locale)!.push(destination);
    }
  }
  const reachable = new Set<string>();
  for (const locale of requested)
    if (graph.has(locale)) {
      const queue = [locale];
      reachable.add(locale);
      for (let cursor = 0; cursor < queue.length; cursor++)
        for (const target of graph.get(queue[cursor]!)!)
          if (!reachable.has(target)) {
            reachable.add(target);
            queue.push(target);
          }
    }
  const cycles: LocaleFallbackCycle[] = [];
  for (const component of stronglyConnected(graph)) {
    if (!component.some((locale) => reachable.has(locale))) continue;
    if (component.length === 1 && !graph.get(component[0]!)!.includes(component[0]!)) continue;
    const loop = witness(graph, component);
    const entering = [...requested]
      .filter((locale) => {
        if (!graph.has(locale)) return false;
        const visited = new Set([locale]);
        const queue = [locale];
        for (let cursor = 0; cursor < queue.length; cursor++) {
          if (component.includes(queue[cursor]!)) return true;
          for (const target of graph.get(queue[cursor]!)!)
            if (!visited.has(target)) {
              visited.add(target);
              queue.push(target);
            }
        }
        return false;
      })
      .sort(cmp);
    cycles.push({
      locales: component,
      witness: loop,
      locations: loop.slice(0, -1).map((locale) => configurations.get(locale)!.location),
      requestedLocales: entering,
    });
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.location.file, b.location.file) ||
      a.location.line - b.location.line ||
      a.location.column - b.location.column ||
      cmp(a.code, b.code) ||
      cmp(a.locale, b.locale) ||
      cmp(a.destination ?? '', b.destination ?? ''),
  );
  return {
    validatorVersion: LOCALE_FALLBACK_CYCLES_VERSION,
    evidenceLevel: 'static_tool',
    cycles,
    diagnostics,
  };
}
