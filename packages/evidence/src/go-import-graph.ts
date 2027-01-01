import { compareImportCycles, type ImportModule } from './import-cycle-delta.js';

const PACKAGE_LIMIT = 1000;
const IMPORT_LIMIT = 10000;

/** A decoded observation from an upstream Go package listing. */
export interface GoPackageObservation {
  readonly importPath: string;
  readonly imports: readonly string[];
  readonly error?: string;
}

/** `complete` is a caller assertion that every package path for this revision was listed. */
export interface GoPackageInventory {
  readonly complete: boolean;
  readonly packages: readonly GoPackageObservation[];
}

/** Scope and external dependency identities are revision specific. */
export interface GoImportRevision {
  readonly inventory: GoPackageInventory;
  readonly inScope: readonly string[];
  readonly externalDependencies: readonly string[];
}

export type GoImportCycleResult =
  | (ReturnType<typeof compareImportCycles> & { readonly status: 'complete' })
  | {
      readonly status: 'inconclusive';
      readonly diagnostics: readonly [{ readonly code: 'inconclusive' }];
      readonly evidenceCeiling: 'static_tool';
    };

function inconclusive(): GoImportCycleResult {
  return {
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
    evidenceCeiling: 'static_tool',
  };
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

export function normalizeGoImportRevision(revision: GoImportRevision): ImportModule[] | undefined {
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
  )
    return undefined;

  const packages = new Map<string, GoPackageObservation>();
  let importsSeen = 0;
  for (const observation of revision.inventory.packages) {
    if (
      !observation ||
      typeof observation !== 'object' ||
      !validPath(observation.importPath) ||
      packages.has(observation.importPath) ||
      !Array.isArray(observation.imports) ||
      (observation.error !== undefined && observation.error !== '')
    )
      return undefined;
    importsSeen += observation.imports.length;
    if (importsSeen > IMPORT_LIMIT) return undefined;
    if (!observation.imports.every(validPath)) return undefined;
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

  const rows: ImportModule[] = [];
  for (const module of [...scope].sort()) {
    const observation = packages.get(module)!;
    const edges: string[] = [];
    for (const target of observation.imports) {
      if (external.has(target)) continue;
      if (!scope.has(target)) return undefined;
      edges.push(target);
    }
    rows.push({ module, imports: edges });
  }
  return rows;
}

/** Compares two bounded, decoded Go inventories without running Go or resolving modules. */
export function compareGoImportCycles(input: {
  readonly base: GoImportRevision;
  readonly head: GoImportRevision;
}): GoImportCycleResult {
  if (!input || typeof input !== 'object') return inconclusive();
  const base = normalizeGoImportRevision(input.base);
  const head = normalizeGoImportRevision(input.head);
  if (!base || !head) return inconclusive();
  try {
    return { status: 'complete', ...compareImportCycles({ base, head }) };
  } catch {
    return inconclusive();
  }
}
