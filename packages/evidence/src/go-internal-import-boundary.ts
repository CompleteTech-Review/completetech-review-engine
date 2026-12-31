const PACKAGE_LIMIT = 1000;
const IMPORT_LIMIT = 10000;
const PATH_LIMIT = 512;

export interface GoInternalPackageObservation {
  readonly importPath: string;
  readonly imports: readonly string[];
  readonly error?: string;
}

export interface GoInternalImportRevision {
  /** The caller-confirmed module identity for this revision. */
  readonly modulePath: string;
  /** `complete` asserts that the full module package listing was decoded. */
  readonly inventory: {
    readonly complete: boolean;
    readonly packages: readonly GoInternalPackageObservation[];
  };
  /** Resolved package paths the caller confirms belong to `modulePath`. */
  readonly sameModulePackagePaths: readonly string[];
}

export interface GoInternalBoundaryViolation {
  readonly status: 'new' | 'persistent';
  readonly importer: string;
  readonly target: string;
  /** The enclosing parent subtree required by the target's internal segment. */
  readonly boundary: string;
}

export type GoInternalImportBoundaryResult =
  | {
      readonly status: 'complete';
      readonly violations: readonly GoInternalBoundaryViolation[];
      readonly evidenceCeiling: 'static_tool';
    }
  | {
      readonly status: 'inconclusive';
      readonly diagnostics: readonly [{ readonly code: 'inconclusive' }];
      readonly evidenceCeiling: 'static_tool';
    };

type Edge = Pick<GoInternalBoundaryViolation, 'importer' | 'target' | 'boundary'>;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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

function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

function normalize(revision: GoInternalImportRevision): Edge[] | undefined {
  if (
    !revision ||
    typeof revision !== 'object' ||
    !validPath(revision.modulePath) ||
    !revision.inventory ||
    revision.inventory.complete !== true ||
    !Array.isArray(revision.inventory.packages) ||
    revision.inventory.packages.length > PACKAGE_LIMIT ||
    !Array.isArray(revision.sameModulePackagePaths) ||
    revision.sameModulePackagePaths.length > PACKAGE_LIMIT
  )
    return undefined;

  const confirmed = new Set<string>();
  for (const path of revision.sameModulePackagePaths) {
    if (!validPath(path) || !within(path, revision.modulePath) || confirmed.has(path))
      return undefined;
    confirmed.add(path);
  }

  const packages = new Map<string, GoInternalPackageObservation>();
  let importCount = 0;
  for (const item of revision.inventory.packages) {
    if (
      !item ||
      typeof item !== 'object' ||
      !validPath(item.importPath) ||
      !within(item.importPath, revision.modulePath) ||
      !confirmed.has(item.importPath) ||
      packages.has(item.importPath) ||
      !Array.isArray(item.imports) ||
      (item.error !== undefined && item.error !== '')
    )
      return undefined;
    importCount += item.imports.length;
    if (importCount > IMPORT_LIMIT || !item.imports.every(validPath)) return undefined;
    packages.set(item.importPath, item);
  }
  if (packages.size !== confirmed.size) return undefined;

  const edges: Edge[] = [];
  const unique = new Set<string>();
  for (const importer of [...packages.keys()].sort(compareText)) {
    for (const target of packages.get(importer)!.imports) {
      // An import that is not a caller-confirmed package in this module cannot
      // safely be classified as an internal-boundary edge.
      if (!confirmed.has(target) || !packages.has(target)) return undefined;
      const segments = target.split('/');
      for (let index = 1; index < segments.length; index += 1) {
        if (segments[index] !== 'internal') continue;
        const boundary = segments.slice(0, index).join('/');
        if (within(importer, boundary)) continue;
        const key = `${importer}\0${target}\0${boundary}`;
        if (!unique.has(key)) {
          unique.add(key);
          edges.push({ importer, target, boundary });
        }
      }
    }
  }
  return edges.sort(
    (a, b) =>
      compareText(a.importer, b.importer) ||
      compareText(a.target, b.target) ||
      compareText(a.boundary, b.boundary),
  );
}

function inconclusive(): GoInternalImportBoundaryResult {
  return {
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
    evidenceCeiling: 'static_tool',
  };
}

/** Compares decoded, caller-confirmed same-module Go imports without running Go. */
export function compareGoInternalImportBoundaries(input: {
  readonly before: GoInternalImportRevision;
  readonly after: GoInternalImportRevision;
}): GoInternalImportBoundaryResult {
  if (!input || typeof input !== 'object') return inconclusive();
  const before = normalize(input.before);
  const after = normalize(input.after);
  if (!before || !after || input.before.modulePath !== input.after.modulePath)
    return inconclusive();

  const previous = new Set(
    before.map((edge) => `${edge.importer}\0${edge.target}\0${edge.boundary}`),
  );
  return {
    status: 'complete',
    violations: after.map((edge) => ({
      ...edge,
      status: previous.has(`${edge.importer}\0${edge.target}\0${edge.boundary}`)
        ? 'persistent'
        : 'new',
    })),
    evidenceCeiling: 'static_tool',
  };
}
