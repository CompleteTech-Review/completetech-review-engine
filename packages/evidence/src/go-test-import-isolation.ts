import { compareGoImportCycles, type GoImportRevision } from './go-import-graph.js';
import type { ImportCycle } from './import-cycle-delta.js';

/** Version of the offline Go test-import isolation comparator. */
export const GO_TEST_IMPORT_ISOLATION_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const IMPORT_LIMIT = 10000;

/** A caller-decoded Go package record with ordinary, internal test, and external test imports. */
export interface GoTestPackageObservation {
  readonly importPath: string;
  readonly imports: readonly string[];
  readonly testImports: readonly string[];
  readonly xTestImports: readonly string[];
  readonly error?: string;
}

/** `complete` is a caller assertion that every package path for this revision was listed. */
export interface GoTestPackageInventory {
  readonly complete: boolean;
  readonly packages: readonly GoTestPackageObservation[];
}

/** Scope and external dependency identities are revision specific. */
export interface GoTestImportRevision {
  readonly inventory: GoTestPackageInventory;
  readonly inScope: readonly string[];
  readonly externalDependencies: readonly string[];
}

export type GoTestImportKind = 'internal_test' | 'external_test';

export interface GoTestOnlyDependencyEdge {
  /** Production package import path whose test suite imports `target`. */
  readonly package: string;
  /** Test suite identity: `package` for internal tests, `${package}_test` for external tests. */
  readonly source: string;
  /** Whether the edge originates from `testImports` or `xTestImports`. */
  readonly kind: GoTestImportKind;
  /** Target package import path imported by the test suite. */
  readonly target: string;
  /** Whether this edge was already present in base or newly introduced in head. */
  readonly status: 'new' | 'existing';
}

export type GoTestImportIsolationResult =
  | {
      readonly status: 'complete';
      readonly validatorVersion: typeof GO_TEST_IMPORT_ISOLATION_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly productionCycles: readonly ImportCycle[];
      readonly testOnlyEdges: readonly GoTestOnlyDependencyEdge[];
      readonly gainedTestOnlyEdges: readonly GoTestOnlyDependencyEdge[];
    }
  | {
      readonly status: 'inconclusive';
      readonly validatorVersion: typeof GO_TEST_IMPORT_ISOLATION_VERSION;
      readonly diagnostics: readonly [{ readonly code: 'inconclusive' }];
      readonly evidenceCeiling: 'static_tool';
    };

interface NormalizedEdge {
  readonly package: string;
  readonly source: string;
  readonly kind: GoTestImportKind;
  readonly target: string;
}

interface NormalizedRevision {
  readonly production: GoImportRevision;
  readonly testOnlyEdges: ReadonlyMap<string, NormalizedEdge>;
}

function inconclusive(): GoTestImportIsolationResult {
  return {
    status: 'inconclusive',
    validatorVersion: GO_TEST_IMPORT_ISOLATION_VERSION,
    diagnostics: [{ code: 'inconclusive' }],
    evidenceCeiling: 'static_tool',
  };
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function edgeKey(edge: NormalizedEdge): string {
  return `${edge.package}\0${edge.kind}\0${edge.source}\0${edge.target}`;
}

function compareEdges(a: NormalizedEdge, b: NormalizedEdge): number {
  return (
    compareStrings(a.package, b.package) ||
    compareStrings(a.kind, b.kind) ||
    compareStrings(a.source, b.source) ||
    compareStrings(a.target, b.target)
  );
}

function normalizeRevision(revision: GoTestImportRevision): NormalizedRevision | undefined {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !revision.inventory ||
    typeof revision.inventory !== 'object' ||
    revision.inventory.complete !== true ||
    !Array.isArray(revision.inventory.packages) ||
    revision.inventory.packages.length > PACKAGE_LIMIT ||
    !Array.isArray(revision.inScope) ||
    revision.inScope.length > PACKAGE_LIMIT ||
    !Array.isArray(revision.externalDependencies) ||
    revision.externalDependencies.length > PACKAGE_LIMIT
  )
    return undefined;

  const packages = new Map<string, GoTestPackageObservation>();
  let importsSeen = 0;

  for (const observation of revision.inventory.packages) {
    if (
      !observation ||
      typeof observation !== 'object' ||
      Array.isArray(observation) ||
      !validPath(observation.importPath) ||
      packages.has(observation.importPath) ||
      !Array.isArray(observation.imports) ||
      !Array.isArray(observation.testImports) ||
      !Array.isArray(observation.xTestImports) ||
      (observation.error !== undefined && observation.error !== '')
    )
      return undefined;

    importsSeen +=
      observation.imports.length + observation.testImports.length + observation.xTestImports.length;
    if (importsSeen > IMPORT_LIMIT) return undefined;
    if (
      !observation.imports.every(validPath) ||
      !observation.testImports.every(validPath) ||
      !observation.xTestImports.every(validPath)
    )
      return undefined;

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

  const testOnlyEdges = new Map<string, NormalizedEdge>();

  for (const pkgPath of [...scope].sort(compareStrings)) {
    const observation = packages.get(pkgPath)!;
    const productionImports = new Set<string>();

    for (const target of observation.imports) {
      if (external.has(target)) continue;
      if (!scope.has(target)) return undefined;
      productionImports.add(target);
    }

    const suites: ReadonlyArray<readonly [GoTestImportKind, string, readonly string[]]> = [
      ['internal_test', pkgPath, observation.testImports],
      ['external_test', `${pkgPath}_test`, observation.xTestImports],
    ];

    for (const [kind, source, list] of suites) {
      for (const target of list) {
        if (external.has(target)) continue;
        if (!scope.has(target)) return undefined;
        if (productionImports.has(target)) continue;
        const edge: NormalizedEdge = { package: pkgPath, source, kind, target };
        testOnlyEdges.set(edgeKey(edge), edge);
      }
    }
  }

  const production: GoImportRevision = {
    inventory: {
      complete: true,
      packages: revision.inventory.packages.map((observation) => ({
        importPath: observation.importPath,
        imports: observation.imports,
        ...(observation.error !== undefined ? { error: observation.error } : {}),
      })),
    },
    inScope: revision.inScope,
    externalDependencies: revision.externalDependencies,
  };

  return { production, testOnlyEdges };
}

/**
 * Separates test-only Go dependency edges from production imports without invoking Go.
 * Production cycles are delegated to `compareGoImportCycles` using ordinary `imports` only.
 */
export function compareGoTestImportIsolation(input: {
  readonly base: GoTestImportRevision;
  readonly head: GoTestImportRevision;
}): GoTestImportIsolationResult {
  if (!input || typeof input !== 'object') return inconclusive();
  const base = normalizeRevision(input.base);
  const head = normalizeRevision(input.head);
  if (!base || !head) return inconclusive();

  const production = compareGoImportCycles({
    base: base.production,
    head: head.production,
  });
  if (production.status !== 'complete') return inconclusive();

  const testOnlyEdges: GoTestOnlyDependencyEdge[] = [...head.testOnlyEdges.values()]
    .sort(compareEdges)
    .map((edge) => ({
      package: edge.package,
      source: edge.source,
      kind: edge.kind,
      target: edge.target,
      status: base.testOnlyEdges.has(edgeKey(edge)) ? 'existing' : 'new',
    }));

  const gainedTestOnlyEdges = testOnlyEdges.filter((edge) => edge.status === 'new');

  return {
    status: 'complete',
    validatorVersion: GO_TEST_IMPORT_ISOLATION_VERSION,
    evidenceCeiling: 'static_tool',
    productionCycles: production.cycles,
    testOnlyEdges,
    gainedTestOnlyEdges,
  };
}
