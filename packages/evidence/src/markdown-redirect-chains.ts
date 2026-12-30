import { validateInternalDocLinks, type DocFile, type DocLink } from './internal-doc-links.js';

/** Resolves caller-supplied exact routes and bounded internal redirect chains. */
export const MARKDOWN_REDIRECT_CHAINS_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;
const MAX_REDIRECT_HOPS = 16;

export interface MarkdownRouteTarget {
  readonly route: string;
  readonly filePath: string;
}
export interface MarkdownRedirect {
  readonly from: string;
  readonly to: string;
}
export interface MarkdownRouteLink extends DocLink {
  readonly sourceRoute: string;
}
export type MarkdownRedirectDiagnosticCode =
  | 'invalid-destination'
  | 'redirect-cycle'
  | 'redirect-depth-exceeded'
  | 'conflicting-redirect'
  | 'dangling-destination'
  | 'unresolved-inventory'
  | 'missing-file'
  | 'missing-anchor'
  | 'unknown-anchors';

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
function routePath(value: unknown): value is string {
  return (
    text(value) &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

interface ResolvedDestination {
  readonly route: string;
  readonly fragment: string;
  readonly hasFragment: boolean;
}
export interface ResolvedMarkdownLink {
  readonly sourcePath: string;
  readonly line: number;
  readonly route: string;
  readonly fragment: string;
}
interface RedirectResolution {
  readonly diagnostics: readonly {
    readonly code: MarkdownRedirectDiagnosticCode;
    readonly sourcePath: string;
    readonly line: number;
  }[];
  readonly successful: readonly (ResolvedMarkdownLink | undefined)[];
}
function resolveDestination(
  baseRoute: string,
  destination: string,
): ResolvedDestination | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  try {
    const path = decodeURIComponent(rawPath);
    const fragment = hash < 0 ? '' : decodeURIComponent(destination.slice(hash + 1));
    if (!text(path, true) || !text(fragment, true) || path.startsWith('/') || path.includes('\\'))
      return undefined;
    const parts = baseRoute.split('/');
    if (path) {
      const pathParts = path.split('/');
      const last = pathParts[pathParts.length - 1];
      if (last === '' || last === '.' || last === '..') return undefined;
      parts.pop();
      for (const part of pathParts) {
        if (part === '..') {
          if (parts.length === 0) return undefined;
          parts.pop();
        } else if (part !== '' && part !== '.') parts.push(part);
      }
    }
    const route = parts.join('/');
    if (!routePath(route)) return undefined;
    return { route, fragment, hasFragment: hash >= 0 };
  } catch {
    return undefined;
  }
}
/** Provenance, authorization and inventory completeness are caller responsibilities. */
function resolveRedirects(input: {
  readonly complete: boolean;
  readonly files: readonly DocFile[];
  readonly routes: readonly MarkdownRouteTarget[];
  readonly redirects: readonly MarkdownRedirect[];
  readonly links: readonly MarkdownRouteLink[];
}): RedirectResolution {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (
    !record(input) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.files) ||
    !Array.isArray(input.routes) ||
    !Array.isArray(input.redirects) ||
    !Array.isArray(input.links) ||
    input.files.length > LIMIT ||
    input.routes.length > LIMIT ||
    input.redirects.length > LIMIT ||
    input.links.length > LIMIT
  )
    invalid();

  // Reuse the established inventory and source-record validation conventions.
  validateInternalDocLinks({ files: input.files, links: input.links });
  const files = new Map(input.files.map((file) => [file.path, file]));
  const routes = new Map<string, string>();
  for (const item of input.routes) {
    if (!record(item) || !routePath(item.route) || !routePath(item.filePath)) invalid();
    if (routes.has(item.route) || !files.has(item.filePath)) invalid();
    routes.set(item.route, item.filePath);
  }
  const redirects = new Map<string, string[]>();
  for (const item of input.redirects) {
    if (!record(item) || !routePath(item.from) || !text(item.to)) invalid();
    const values = redirects.get(item.from) ?? [];
    values.push(item.to);
    redirects.set(item.from, values);
  }

  const diagnostics: {
    code: MarkdownRedirectDiagnosticCode;
    sourcePath: string;
    line: number;
  }[] = [];
  const successful: (ResolvedMarkdownLink | undefined)[] = [];
  for (const link of input.links) {
    if (!routePath(link.sourceRoute)) invalid();
    const mappedSource = routes.get(link.sourceRoute);
    if (mappedSource !== undefined && mappedSource !== link.sourcePath) invalid();
    const original = resolveDestination(link.sourceRoute, link.destination);
    if (!original) {
      successful.push(undefined);
      if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(link.destination)) continue;
      diagnostics.push({
        code: 'invalid-destination',
        sourcePath: link.sourcePath,
        line: link.line,
      });
      continue;
    }
    let current = original.route;
    let fragment = original.fragment;
    const visited = new Set<string>();
    let outcome: MarkdownRedirectDiagnosticCode | undefined;
    for (let hop = 0; ; hop += 1) {
      const candidates = redirects.get(current);
      if (candidates) {
        if (candidates.length !== 1) {
          outcome = 'conflicting-redirect';
          break;
        }
        if (visited.has(current)) {
          outcome = 'redirect-cycle';
          break;
        }
        if (hop >= MAX_REDIRECT_HOPS) {
          outcome = 'redirect-depth-exceeded';
          break;
        }
        visited.add(current);
        const next = resolveDestination(current, candidates[0]!);
        if (!next) {
          outcome = 'invalid-destination';
          break;
        }
        current = next.route;
        if (next.hasFragment) fragment = next.fragment;
        continue;
      }
      const targetPath = routes.get(current);
      if (!targetPath) outcome = input.complete ? 'dangling-destination' : 'unresolved-inventory';
      else if (fragment) {
        const anchors = files.get(targetPath)!.anchors;
        if (!anchors) outcome = 'unknown-anchors';
        else if (!anchors.includes(fragment)) outcome = 'missing-anchor';
      }
      break;
    }
    if (outcome) diagnostics.push({ code: outcome, sourcePath: link.sourcePath, line: link.line });
    successful.push(
      outcome
        ? undefined
        : { sourcePath: link.sourcePath, line: link.line, route: current, fragment },
    );
  }
  return { diagnostics, successful };
}

/** Provenance, authorization and inventory completeness are caller responsibilities. */
export function resolveMarkdownRedirectChains(input: {
  readonly complete: boolean;
  readonly files: readonly DocFile[];
  readonly routes: readonly MarkdownRouteTarget[];
  readonly redirects: readonly MarkdownRedirect[];
  readonly links: readonly MarkdownRouteLink[];
}): {
  readonly validatorVersion: typeof MARKDOWN_REDIRECT_CHAINS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly {
    readonly code: MarkdownRedirectDiagnosticCode;
    readonly sourcePath: string;
    readonly line: number;
  }[];
} {
  const result = resolveRedirects(input);
  return {
    validatorVersion: MARKDOWN_REDIRECT_CHAINS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics: result.diagnostics,
  };
}

/** Internal destination details for deterministic comparisons; not re-exported by the package. */
export function resolveMarkdownRedirectDetails(input: Parameters<typeof resolveMarkdownRedirectChains>[0]) {
  return resolveRedirects(input);
}
