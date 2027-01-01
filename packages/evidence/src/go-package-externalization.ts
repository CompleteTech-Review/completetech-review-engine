import type { GoImportRevision } from './go-import-graph.js';

/** Reports retained Go edges whose target moves from the reviewed inventory to declared external scope. */
export const GO_PACKAGE_EXTERNALIZATION_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const IMPORT_LIMIT = 10000;
const PATH_LIMIT = 512;

export interface GoPackageExternalization {
  readonly importer: string;
  readonly target: string;
  readonly fromScope: 'in_scope';
  readonly toScope: 'external';
}

export type GoPackageExternalizationResult =
  | {
      readonly status: 'complete';
      readonly validatorVersion: typeof GO_PACKAGE_EXTERNALIZATION_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly externalizations: readonly GoPackageExternalization[];
    }
  | {
      readonly status: 'inconclusive';
      readonly validatorVersion: typeof GO_PACKAGE_EXTERNALIZATION_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly diagnostics: readonly [{ readonly code: 'inconclusive' }];
    };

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

function normalizeRevision(revision: GoImportRevision):
  | {
      scope: Set<string>;
      external: Set<string>;
      imports: Map<string, Set<string>>;
    }
  | undefined {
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
    )
      return undefined;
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

  const imports = new Map<string, Set<string>>();
  for (const path of scope) {
    const observation = packages.get(path)!;
    for (const target of observation.imports) {
      if (!scope.has(target) && !external.has(target)) return undefined;
    }
    imports.set(path, new Set(observation.imports));
  }
  return { scope, external, imports };
}

function inconclusive(): GoPackageExternalizationResult {
  return {
    status: 'inconclusive',
    validatorVersion: GO_PACKAGE_EXTERNALIZATION_VERSION,
    evidenceCeiling: 'static_tool',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compares complete decoded inventories; it does not invoke Go or resolve dependencies. */
export function detectGoPackageExternalization(input: {
  readonly base: GoImportRevision;
  readonly head: GoImportRevision;
}): GoPackageExternalizationResult {
  if (!input || typeof input !== 'object') return inconclusive();
  const base = normalizeRevision(input.base);
  const head = normalizeRevision(input.head);
  if (!base || !head) return inconclusive();

  const externalizations: GoPackageExternalization[] = [];
  for (const importer of [...head.scope].sort(compareText)) {
    if (!base.scope.has(importer)) continue;
    const baseImports = base.imports.get(importer)!;
    for (const target of [...head.imports.get(importer)!].sort(compareText)) {
      if (baseImports.has(target) && base.scope.has(target) && head.external.has(target)) {
        externalizations.push({ importer, target, fromScope: 'in_scope', toScope: 'external' });
      }
    }
  }
  return {
    status: 'complete',
    validatorVersion: GO_PACKAGE_EXTERNALIZATION_VERSION,
    evidenceCeiling: 'static_tool',
    externalizations,
  };
}
