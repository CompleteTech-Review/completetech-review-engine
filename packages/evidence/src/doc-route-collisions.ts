import type { DocFile } from './internal-doc-links.js';

/** Detects newly ambiguous internal links using exact published route inventories. */
export const DOC_ROUTE_COLLISIONS_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;
const MAX_REDIRECT_HOPS = 16;

export interface DocRouteTarget {
  readonly route: string;
  readonly filePath: string;
}
export interface DocRouteRedirect {
  readonly from: string;
  readonly to: string;
}
export interface DocRouteLink {
  readonly sourcePath: string;
  readonly sourceRoute: string;
  readonly line: number;
  readonly destination: string;
}
export interface DocRouteSnapshot {
  readonly complete: boolean;
  readonly files: readonly DocFile[];
  readonly routes: readonly DocRouteTarget[];
  readonly redirects: readonly DocRouteRedirect[];
  readonly links: readonly DocRouteLink[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown, allowEmpty = false): value is string {
  return (
    typeof value === 'string' &&
    (allowEmpty || value.length > 0) &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}
function path(value: unknown): value is string {
  return (
    text(value) &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function resolveDestination(baseRoute: string, destination: string) {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  try {
    const relative = decodeURIComponent(rawPath);
    const fragment = hash < 0 ? '' : decodeURIComponent(destination.slice(hash + 1));
    if (
      !text(relative, true) ||
      !text(fragment, true) ||
      relative.startsWith('/') ||
      relative.includes('\\')
    )
      return undefined;
    const parts = baseRoute.split('/');
    if (relative) {
      const segments = relative.split('/');
      if (['', '.', '..'].includes(segments.at(-1)!)) return undefined;
      parts.pop();
      for (const segment of segments) {
        if (segment === '..') {
          if (!parts.length) return undefined;
          parts.pop();
        } else if (segment !== '' && segment !== '.') parts.push(segment);
      }
    }
    const route = parts.join('/');
    if (!path(route)) return undefined;
    return { route, fragment, hasFragment: hash >= 0 };
  } catch {
    return undefined;
  }
}

interface ResolvedLink {
  readonly route: string;
  readonly fragment: string;
  readonly sourcePath: string;
  readonly line: number;
}
function prepare(snapshot: DocRouteSnapshot): {
  complete: boolean;
  routes: Map<string, string[]>;
  redirects: Map<string, string[]>;
  links: ResolvedLink[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (
    !record(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.files) ||
    !Array.isArray(snapshot.routes) ||
    !Array.isArray(snapshot.redirects) ||
    !Array.isArray(snapshot.links) ||
    snapshot.files.length > LIMIT ||
    snapshot.routes.length > LIMIT ||
    snapshot.redirects.length > LIMIT ||
    snapshot.links.length > LIMIT
  )
    invalid();
  const files = new Map<string, DocFile>();
  let anchors = 0;
  for (const file of snapshot.files) {
    if (!record(file) || !path(file.path) || files.has(file.path)) invalid();
    if (file.anchors !== undefined) {
      if (!Array.isArray(file.anchors)) invalid();
      anchors += file.anchors.length;
      if (anchors > LIMIT || file.anchors.some((item) => !text(item) || item.length === 0))
        invalid();
    }
    files.set(file.path, file as DocFile);
  }
  const routes = new Map<string, string[]>();
  for (const item of snapshot.routes) {
    if (!record(item) || !path(item.route) || !path(item.filePath) || !files.has(item.filePath))
      invalid();
    const candidates = routes.get(item.route) ?? [];
    if (!candidates.includes(item.filePath)) candidates.push(item.filePath);
    routes.set(item.route, candidates);
  }
  for (const candidates of routes.values()) candidates.sort();
  const redirects = new Map<string, string[]>();
  for (const item of snapshot.redirects) {
    if (!record(item) || !path(item.from) || !text(item.to)) invalid();
    const targets = redirects.get(item.from) ?? [];
    targets.push(item.to);
    redirects.set(item.from, targets);
  }
  const links: ResolvedLink[] = [];
  for (const link of snapshot.links) {
    if (
      !record(link) ||
      !path(link.sourcePath) ||
      !files.has(link.sourcePath) ||
      !path(link.sourceRoute) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !text(link.destination)
    )
      invalid();
    const sourceCandidates = routes.get(link.sourceRoute);
    if (sourceCandidates && !sourceCandidates.includes(link.sourcePath)) invalid();
    const resolved = resolveDestination(link.sourceRoute, link.destination);
    if (!resolved) {
      if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(link.destination)) continue;
      // Invalid destinations cannot name a candidate route.
      continue;
    }
    links.push({
      route: resolved.route,
      fragment: resolved.fragment,
      sourcePath: link.sourcePath,
      line: link.line,
    });
  }
  return { complete: snapshot.complete, routes, redirects, links };
}

/** Provenance and inventory completeness are caller responsibilities. */
export function detectDocRouteCollisions(input: {
  readonly before: DocRouteSnapshot;
  readonly after: DocRouteSnapshot;
}): {
  readonly validatorVersion: typeof DOC_ROUTE_COLLISIONS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly {
    readonly code: 'new-ambiguous-route' | 'unresolved-inventory';
    readonly sourcePath: string;
    readonly line: number;
    readonly route?: string;
    readonly candidates?: readonly string[];
  }[];
} {
  if (!record(input)) throw new Error('invalid normalized input');
  const before = prepare(input.before);
  const after = prepare(input.after);
  const diagnostics: {
    code: 'new-ambiguous-route' | 'unresolved-inventory';
    sourcePath: string;
    line: number;
    route?: string;
    candidates?: readonly string[];
  }[] = [];
  for (const link of after.links) {
    let route = link.route;
    const visited = new Set<string>();
    for (let hop = 0; ; hop += 1) {
      const targets = after.redirects.get(route);
      if (!targets) break;
      if (targets.length !== 1 || visited.has(route) || hop >= MAX_REDIRECT_HOPS) break;
      visited.add(route);
      const next = resolveDestination(route, targets[0]!);
      if (!next) break;
      route = next.route;
    }
    const candidates = after.routes.get(route) ?? [];
    if (candidates.length > 1) {
      let oldRoute = link.route;
      const oldVisited = new Set<string>();
      for (let hop = 0; ; hop += 1) {
        const targets = before.redirects.get(oldRoute);
        if (
          !targets ||
          targets.length !== 1 ||
          oldVisited.has(oldRoute) ||
          hop >= MAX_REDIRECT_HOPS
        )
          break;
        oldVisited.add(oldRoute);
        const next = resolveDestination(oldRoute, targets[0]!);
        if (!next) break;
        oldRoute = next.route;
      }
      if ((before.routes.get(oldRoute)?.length ?? 0) < 2) {
        diagnostics.push({
          code: 'new-ambiguous-route',
          sourcePath: link.sourcePath,
          line: link.line,
          route,
          candidates: [...candidates],
        });
      }
    } else if (candidates.length === 0 && !after.complete) {
      diagnostics.push({
        code: 'unresolved-inventory',
        sourcePath: link.sourcePath,
        line: link.line,
      });
    }
  }
  return {
    validatorVersion: DOC_ROUTE_COLLISIONS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
