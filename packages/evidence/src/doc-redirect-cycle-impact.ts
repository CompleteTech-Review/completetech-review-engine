import {
  resolveMarkdownRedirectChains,
  type MarkdownRedirect,
  type MarkdownRouteLink,
  type MarkdownRouteTarget,
} from './markdown-redirect-chains.js';
import type { DocFile } from './internal-doc-links.js';

/** Compares retained callers against caller-normalized documentation revisions. */
export const DOC_REDIRECT_CYCLE_IMPACT_VERSION = '1.0.0';
const PATH_LIMIT = 512;
const MAX_REDIRECT_HOPS = 16;

export interface DocRedirectCycleRevision {
  readonly complete: boolean;
  readonly files: readonly DocFile[];
  readonly routes: readonly MarkdownRouteTarget[];
  readonly redirects: readonly MarkdownRedirect[];
  readonly links: readonly MarkdownRouteLink[];
}

export interface DocRedirectCycleCaller {
  readonly sourcePath: string;
  readonly line: number;
  readonly sourceRoute: string;
  readonly destination: string;
  /** Routes from the link's immediate target through its first cycle route. */
  readonly entryChain: readonly string[];
}

export interface DocRedirectCycleImpact {
  readonly status: 'new-cycle' | 'new-callers';
  readonly cycle: readonly string[];
  readonly callers: readonly DocRedirectCycleCaller[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function route(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function canonicalCycle(cycle: readonly string[]): string[] {
  let best = 0;
  for (let i = 1; i < cycle.length; i += 1) {
    for (let offset = 0; offset < cycle.length; offset += 1) {
      const left = cycle[(i + offset) % cycle.length]!;
      const right = cycle[(best + offset) % cycle.length]!;
      if (left < right) {
        best = i;
        break;
      }
      if (left > right) break;
    }
  }
  return [...cycle.slice(best), ...cycle.slice(0, best)];
}
function cycleKey(cycle: readonly string[]): string {
  return JSON.stringify(cycle);
}

// Mirrors the resolver's normalized relative-route semantics for trace attribution.
function resolvedRoute(base: string, destination: string): string | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  try {
    const path = decodeURIComponent(rawPath);
    if (path.startsWith('/') || path.includes('\\')) return undefined;
    const parts = base.split('/');
    if (path) {
      const pathParts = path.split('/');
      if (pathParts.at(-1) === '' || pathParts.at(-1) === '.' || pathParts.at(-1) === '..')
        return undefined;
      parts.pop();
      for (const part of pathParts) {
        if (part === '..') {
          if (parts.length === 0) return undefined;
          parts.pop();
        } else if (part !== '' && part !== '.') parts.push(part);
      }
    }
    const result = parts.join('/');
    return route(result) ? result : undefined;
  } catch {
    return undefined;
  }
}

function trace(
  start: string,
  redirects: ReadonlyMap<string, string>,
): { cycle: string[]; entryChain: string[] } | undefined {
  const seen = new Map<string, number>();
  const chain: string[] = [];
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const prior = seen.get(current);
    if (prior !== undefined) {
      const loop = chain.slice(prior);
      return { cycle: canonicalCycle(loop), entryChain: chain.slice(0, prior + 1) };
    }
    seen.set(current, chain.length);
    chain.push(current);
    const target = redirects.get(current);
    if (target === undefined || hop === MAX_REDIRECT_HOPS) return undefined;
    const next = resolvedRoute(current, target);
    if (next === undefined) return undefined;
    current = next;
  }
  return undefined;
}

function normalized(revision: DocRedirectCycleRevision): Map<string, string> {
  if (!record(revision) || typeof revision.complete !== 'boolean') invalid();
  // The established resolver validates every collection, field and hop outcome.
  resolveMarkdownRedirectChains(revision);
  const redirects = new Map<string, string>();
  for (const item of revision.redirects) {
    if (redirects.has(item.from)) continue;
    redirects.set(item.from, item.to);
  }
  return redirects;
}

function linkKey(link: MarkdownRouteLink): string {
  return JSON.stringify([link.sourcePath, link.line, link.destination]);
}

export function compareDocRedirectCycleImpact(input: {
  readonly base: DocRedirectCycleRevision;
  readonly head: DocRedirectCycleRevision;
}): {
  readonly validatorVersion: typeof DOC_REDIRECT_CYCLE_IMPACT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly complete: boolean;
  readonly cycles: readonly DocRedirectCycleImpact[];
} {
  if (!record(input)) invalid();
  const baseRedirects = normalized(input.base);
  const headRedirects = normalized(input.head);
  if (!input.base.complete || !input.head.complete) {
    return {
      validatorVersion: DOC_REDIRECT_CYCLE_IMPACT_VERSION,
      evidenceCeiling: 'static_tool',
      complete: false,
      cycles: [],
    };
  }

  const baseCycles = new Set<string>();
  for (const from of baseRedirects.keys()) {
    const found = trace(from, baseRedirects);
    if (found) baseCycles.add(cycleKey(found.cycle));
  }
  const baseLinks = new Set(input.base.links.map(linkKey));
  const groups = new Map<string, { cycle: string[]; callers: DocRedirectCycleCaller[] }>();
  for (const link of input.head.links) {
    if (!baseLinks.has(linkKey(link))) continue;
    const resolution = resolveMarkdownRedirectChains({
      complete: input.head.complete,
      files: input.head.files,
      routes: input.head.routes,
      redirects: input.head.redirects,
      links: [link],
    });
    if (!resolution.diagnostics.some((item) => item.code === 'redirect-cycle')) continue;
    const initial = resolvedRoute(link.sourceRoute, link.destination);
    if (initial === undefined) continue;
    const found = trace(initial, headRedirects);
    if (!found) continue;
    const key = cycleKey(found.cycle);
    const group = groups.get(key) ?? { cycle: found.cycle, callers: [] };
    group.callers.push({
      sourcePath: link.sourcePath,
      line: link.line,
      sourceRoute: link.sourceRoute,
      destination: link.destination,
      entryChain: found.entryChain,
    });
    groups.set(key, group);
  }

  const cycles = [...groups.values()]
    .map(({ cycle, callers }) => ({
      status: baseCycles.has(cycleKey(cycle)) ? ('new-callers' as const) : ('new-cycle' as const),
      cycle,
      callers: callers.sort((a, b) =>
        a.sourcePath < b.sourcePath
          ? -1
          : a.sourcePath > b.sourcePath
            ? 1
            : a.line - b.line ||
              (a.sourceRoute < b.sourceRoute
                ? -1
                : a.sourceRoute > b.sourceRoute
                  ? 1
                  : a.destination < b.destination
                    ? -1
                    : a.destination > b.destination
                      ? 1
                      : 0),
      ),
    }))
    .sort((a, b) => {
      const left = cycleKey(a.cycle);
      const right = cycleKey(b.cycle);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  return {
    validatorVersion: DOC_REDIRECT_CYCLE_IMPACT_VERSION,
    evidenceCeiling: 'static_tool',
    complete: true,
    cycles,
  };
}
