import type { GoImportRevision } from './go-import-graph.js';

/** Descriptive-only detector for new direct Go imports bypassing an existing indirect path. */
export const GO_IMPORT_PATH_SHORTENING_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const IMPORT_LIMIT = 10000;
const PATH_LIMIT = 512;
const TARGET_LIMIT = 64;
const TAG_LIMIT = 64;
const TAG_LENGTH_LIMIT = 128;
const SHORTENING_LIMIT = 1000;
const TRAVERSAL_STEP_LIMIT = 100000;

export type GoImportScopeKind = 'production' | 'includes-tests';

export interface GoImportBuildProfile {
  readonly targetOS: string;
  readonly architecture: string;
  readonly buildTags: readonly string[];
  readonly importScope: GoImportScopeKind;
}

export interface GoImportPathShorteningInput {
  readonly base: GoImportRevision;
  readonly head: GoImportRevision;
  readonly baseProfile: GoImportBuildProfile;
  readonly headProfile: GoImportBuildProfile;
  readonly scopeConfirmed: boolean;
}

export interface GoImportPathShortening {
  readonly edge: {
    readonly from: string;
    readonly to: string;
  };
  readonly priorWitness: readonly string[];
  readonly hopCount: number;
  readonly intermediates: readonly string[];
}

export type GoImportPathShorteningDiagnosticCode =
  'inconclusive' | 'unconfirmed-scope' | 'profile-mismatch' | 'traversal-limit-exceeded';

export type GoImportPathShorteningResult =
  | {
      readonly status: 'complete';
      readonly validatorVersion: typeof GO_IMPORT_PATH_SHORTENING_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly profile: GoImportBuildProfile;
      readonly shortenings: readonly GoImportPathShortening[];
      readonly truncated: boolean;
    }
  | {
      readonly status: 'inconclusive';
      readonly validatorVersion: typeof GO_IMPORT_PATH_SHORTENING_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly diagnostics: readonly [{ readonly code: GoImportPathShorteningDiagnosticCode }];
    };

type Graph = Map<string, string[]>;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inconclusive(code: GoImportPathShorteningDiagnosticCode): GoImportPathShorteningResult {
  return {
    status: 'inconclusive',
    validatorVersion: GO_IMPORT_PATH_SHORTENING_VERSION,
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

function validTarget(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_]+$/.test(value) && value.length <= TARGET_LIMIT;
}

function normalizeProfile(profile: GoImportBuildProfile): GoImportBuildProfile | undefined {
  if (!profile || typeof profile !== 'object') return undefined;
  if (!validTarget(profile.targetOS) || !validTarget(profile.architecture)) return undefined;
  if (profile.importScope !== 'production' && profile.importScope !== 'includes-tests') {
    return undefined;
  }
  if (!Array.isArray(profile.buildTags) || profile.buildTags.length > TAG_LIMIT) return undefined;
  if (
    !profile.buildTags.every(
      (tag) =>
        typeof tag === 'string' &&
        tag.length > 0 &&
        tag.length <= TAG_LENGTH_LIMIT &&
        /^[A-Za-z0-9_.]+$/.test(tag),
    )
  ) {
    return undefined;
  }
  return {
    targetOS: profile.targetOS,
    architecture: profile.architecture,
    buildTags: [...new Set(profile.buildTags)].sort(compareText),
    importScope: profile.importScope,
  };
}

function profilesMatch(left: GoImportBuildProfile, right: GoImportBuildProfile): boolean {
  return (
    left.targetOS === right.targetOS &&
    left.architecture === right.architecture &&
    left.importScope === right.importScope &&
    left.buildTags.length === right.buildTags.length &&
    left.buildTags.every((tag, index) => tag === right.buildTags[index])
  );
}

function normalizeRevision(revision: GoImportRevision): Graph | undefined {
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

  const external = new Set<string>();
  for (const path of revision.externalDependencies) {
    if (!validPath(path) || external.has(path) || scope.has(path)) return undefined;
    external.add(path);
  }

  const graph: Graph = new Map();
  for (const pkg of [...scope].sort(compareText)) {
    const observation = packages.get(pkg)!;
    const edges = new Set<string>();
    for (const target of observation.imports) {
      if (external.has(target)) continue;
      if (!scope.has(target)) return undefined;
      edges.add(target);
    }
    graph.set(pkg, [...edges].sort(compareText));
  }
  return graph;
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

function findShortestPriorWitnesses(
  graph: Graph,
  source: string,
  targets: Set<string>,
  budget: { steps: number },
): Map<string, string[]> | 'limit-exceeded' {
  const found = new Map<string, string[]>();
  const queue = [source];
  const previous = new Map<string, string | null>([[source, null]]);
  let remaining = targets.size;

  for (let index = 0; index < queue.length && remaining > 0; index += 1) {
    const current = queue[index]!;
    const neighbors = graph.get(current)!;
    for (const next of neighbors) {
      budget.steps += 1;
      if (budget.steps > TRAVERSAL_STEP_LIMIT) return 'limit-exceeded';
      if (previous.has(next)) continue;
      previous.set(next, current);
      queue.push(next);
      if (targets.has(next)) {
        found.set(next, reconstructPath(source, next, previous));
        remaining -= 1;
        if (remaining === 0) break;
      }
    }
  }

  return found;
}

/**
 * Identifies newly added direct Go package imports that bypass an existing indirect path
 * inside a caller-confirmed matching build and import scope.
 *
 * Results are descriptive `static_tool` evidence only: this module does not infer
 * architectural violations, invoke `go list`, or verify upstream provenance.
 */
export function detectGoImportPathShortening(
  input: GoImportPathShorteningInput,
): GoImportPathShorteningResult {
  if (!input || typeof input !== 'object') return inconclusive('inconclusive');
  if (input.scopeConfirmed !== true) return inconclusive('unconfirmed-scope');

  const baseProfile = normalizeProfile(input.baseProfile);
  const headProfile = normalizeProfile(input.headProfile);
  if (!baseProfile || !headProfile) return inconclusive('inconclusive');
  if (!profilesMatch(baseProfile, headProfile)) return inconclusive('profile-mismatch');

  const base = normalizeRevision(input.base);
  const head = normalizeRevision(input.head);
  if (!base || !head) return inconclusive('inconclusive');

  const budget = { steps: 0 };
  const shortenings: GoImportPathShortening[] = [];
  let truncated = false;

  for (const [source, headImports] of head) {
    const baseImports = base.get(source);
    if (!baseImports) continue;
    const baseDirect = new Set(baseImports);
    const addedTargets = new Set<string>();
    for (const target of headImports) {
      if (target === source) continue;
      if (baseDirect.has(target)) continue;
      if (!base.has(target)) continue;
      addedTargets.add(target);
    }
    if (addedTargets.size === 0) continue;

    const witnesses = findShortestPriorWitnesses(base, source, addedTargets, budget);
    if (witnesses === 'limit-exceeded') return inconclusive('traversal-limit-exceeded');

    for (const target of [...addedTargets].sort(compareText)) {
      const priorWitness = witnesses.get(target);
      if (!priorWitness || priorWitness.length < 3) continue;
      if (shortenings.length >= SHORTENING_LIMIT) {
        truncated = true;
        break;
      }
      shortenings.push({
        edge: { from: source, to: target },
        priorWitness,
        hopCount: priorWitness.length - 1,
        intermediates: priorWitness.slice(1, -1),
      });
    }
    if (truncated) break;
  }

  return {
    status: 'complete',
    validatorVersion: GO_IMPORT_PATH_SHORTENING_VERSION,
    evidenceCeiling: 'static_tool',
    profile: baseProfile,
    shortenings,
    truncated,
  };
}
