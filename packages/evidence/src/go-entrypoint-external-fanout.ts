import type { GoImportRevision } from './go-import-graph.js';

/** Descriptive-only detector for newly reachable external Go dependencies per retained entry package. */
export const GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const IMPORT_LIMIT = 10000;
const PATH_LIMIT = 512;
const ADDITION_LIMIT = 1000;
const TRAVERSAL_STEP_LIMIT = 100000;

export interface GoEntrypointExternalFanoutInput {
  readonly base: GoImportRevision;
  readonly head: GoImportRevision;
  /** Entry package import paths to compare. Only paths in both revisions' `inScope` are retained. */
  readonly entrypoints: readonly string[];
}

export interface GoEntrypointExternalAddition {
  readonly entrypoint: string;
  readonly dependency: string;
  /** Shortest deterministic path from `entrypoint` through internal packages, ending at `dependency`. */
  readonly witness: readonly string[];
  readonly hopCount: number;
  /** Internal intermediate packages strictly between `entrypoint` and `dependency`. */
  readonly intermediates: readonly string[];
}

export type GoEntrypointExternalFanoutDiagnosticCode = 'inconclusive' | 'traversal-limit-exceeded';

export type GoEntrypointExternalFanoutResult =
  | {
      readonly status: 'complete';
      readonly validatorVersion: typeof GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly retainedEntrypoints: readonly string[];
      readonly additions: readonly GoEntrypointExternalAddition[];
      readonly truncated: boolean;
    }
  | {
      readonly status: 'inconclusive';
      readonly validatorVersion: typeof GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly diagnostics: readonly [{ readonly code: GoEntrypointExternalFanoutDiagnosticCode }];
    };

interface NormalizedRevision {
  readonly internal: ReadonlyMap<string, readonly string[]>;
  readonly external: ReadonlyMap<string, readonly string[]>;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inconclusive(
  code: GoEntrypointExternalFanoutDiagnosticCode,
): GoEntrypointExternalFanoutResult {
  return {
    status: 'inconclusive',
    validatorVersion: GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION,
    evidenceCeiling: 'static_tool',
    diagnostics: [{ code }],
  };
}

function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeEntrypoints(entrypoints: readonly string[]): string[] | undefined {
  if (!Array.isArray(entrypoints) || entrypoints.length > PACKAGE_LIMIT) return undefined;
  const seen = new Set<string>();
  for (const path of entrypoints) {
    if (!validPath(path) || seen.has(path)) return undefined;
    seen.add(path);
  }
  return [...seen].sort(compareText);
}

function normalizeRevision(revision: GoImportRevision): NormalizedRevision | undefined {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !revision.inventory ||
    revision.inventory.complete !== true ||
    !Array.isArray(revision.inventory.packages) ||
    revision.inventory.packages.length > PACKAGE_LIMIT ||
    !Array.isArray(revision.inScope) ||
    revision.inScope.length > PACKAGE_LIMIT ||
    !Array.isArray(revision.externalDependencies) ||
    revision.externalDependencies.length > PACKAGE_LIMIT
  ) {
    return undefined;
  }

  const packages = new Map<string, GoImportRevision['inventory']['packages'][number]>();
  let importsSeen = 0;
  for (const observation of revision.inventory.packages) {
    if (
      !observation ||
      typeof observation !== 'object' ||
      !validPath(observation.importPath) ||
      packages.has(observation.importPath) ||
      !Array.isArray(observation.imports) ||
      (observation.error !== undefined && observation.error !== '')
    ) {
      return undefined;
    }
    importsSeen += observation.imports.length;
    if (importsSeen > IMPORT_LIMIT || !observation.imports.every(validPath)) return undefined;
    packages.set(observation.importPath, observation);
  }

  const scope = new Set<string>();
  for (const path of revision.inScope) {
    if (!validPath(path) || scope.has(path) || !packages.has(path)) return undefined;
    scope.add(path);
  }

  const declaredExternal = new Set<string>();
  for (const path of revision.externalDependencies) {
    if (!validPath(path) || declaredExternal.has(path) || scope.has(path)) return undefined;
    declaredExternal.add(path);
  }

  const internal = new Map<string, readonly string[]>();
  const external = new Map<string, readonly string[]>();
  for (const pkg of [...scope].sort(compareText)) {
    const observation = packages.get(pkg)!;
    const internalEdges = new Set<string>();
    const externalEdges = new Set<string>();
    for (const target of observation.imports) {
      if (declaredExternal.has(target)) {
        externalEdges.add(target);
        continue;
      }
      if (!scope.has(target)) return undefined;
      internalEdges.add(target);
    }
    internal.set(pkg, [...internalEdges].sort(compareText));
    external.set(pkg, [...externalEdges].sort(compareText));
  }
  return { internal, external };
}

function reconstructPath(
  source: string,
  target: string,
  previous: Map<string, string | null>,
): string[] {
  const path = [target];
  let current = target;
  while (current !== source) {
    const parent = previous.get(current);
    if (parent === null || parent === undefined) break;
    path.push(parent);
    current = parent;
  }
  path.reverse();
  return path;
}

function collectReachableExternalWitnesses(
  graph: NormalizedRevision,
  entrypoint: string,
  budget: { steps: number },
): Map<string, string[]> | 'limit-exceeded' {
  const witnesses = new Map<string, string[]>();
  const queue = [entrypoint];
  const previous = new Map<string, string | null>([[entrypoint, null]]);

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]!;
    const externalDeps = graph.external.get(current)!;
    for (const dep of externalDeps) {
      budget.steps += 1;
      if (budget.steps > TRAVERSAL_STEP_LIMIT) return 'limit-exceeded';
      if (!witnesses.has(dep)) {
        witnesses.set(dep, [...reconstructPath(entrypoint, current, previous), dep]);
      }
    }

    const internalNeighbors = graph.internal.get(current)!;
    for (const next of internalNeighbors) {
      budget.steps += 1;
      if (budget.steps > TRAVERSAL_STEP_LIMIT) return 'limit-exceeded';
      if (previous.has(next)) continue;
      previous.set(next, current);
      queue.push(next);
    }
  }

  return witnesses;
}

/**
 * Finds external dependencies newly reachable from each retained Go entry package between
 * two complete `GoImportRevision` inventories, returning a shortest deterministic witness
 * chain per added `(entrypoint, dependency)` pair.
 *
 * Traversal follows only declared internal (`inScope`) packages and stops at each
 * explicitly declared external import. Results are descriptive `static_tool` evidence only:
 * this module does not run `go list`, download modules, or verify upstream provenance.
 */
export function detectGoEntrypointExternalFanout(
  input: GoEntrypointExternalFanoutInput,
): GoEntrypointExternalFanoutResult {
  if (!input || typeof input !== 'object') return inconclusive('inconclusive');

  const entrypoints = normalizeEntrypoints(input.entrypoints);
  if (!entrypoints) return inconclusive('inconclusive');

  const base = normalizeRevision(input.base);
  const head = normalizeRevision(input.head);
  if (!base || !head) return inconclusive('inconclusive');

  const retainedEntrypoints = entrypoints.filter(
    (entry) => base.internal.has(entry) && head.internal.has(entry),
  );

  const budget = { steps: 0 };
  const additions: GoEntrypointExternalAddition[] = [];
  let truncated = false;

  for (const entrypoint of retainedEntrypoints) {
    const baseWitnesses = collectReachableExternalWitnesses(base, entrypoint, budget);
    if (baseWitnesses === 'limit-exceeded') return inconclusive('traversal-limit-exceeded');

    const headWitnesses = collectReachableExternalWitnesses(head, entrypoint, budget);
    if (headWitnesses === 'limit-exceeded') return inconclusive('traversal-limit-exceeded');

    for (const dependency of [...headWitnesses.keys()].sort(compareText)) {
      if (baseWitnesses.has(dependency)) continue;
      if (additions.length >= ADDITION_LIMIT) {
        truncated = true;
        break;
      }
      const witness = headWitnesses.get(dependency)!;
      additions.push({
        entrypoint,
        dependency,
        witness,
        hopCount: witness.length - 1,
        intermediates: witness.slice(1, -1),
      });
    }
    if (truncated) break;
  }

  return {
    status: 'complete',
    validatorVersion: GO_ENTRYPOINT_EXTERNAL_FANOUT_VERSION,
    evidenceCeiling: 'static_tool',
    retainedEntrypoints,
    additions,
    truncated,
  };
}
