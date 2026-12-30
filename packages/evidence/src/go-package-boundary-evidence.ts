import { type GoImportRevision, type GoPackageObservation } from './go-import-graph.js';
import {
  compareImportBoundaries,
  type DependencyCruiserViolation,
  type ImportBoundarySnapshot,
  type ImportModule,
} from './import-boundary-delta.js';

const PACKAGE_LIMIT = 1000;
const IMPORT_LIMIT = 10000;
const RULE_LIMIT = 1000;
const RULE_MEMBER_LIMIT = 10000;
const VIOLATION_LIMIT = 10000;
const PATH_LIMIT = 512;
const RULE_NAME_LIMIT = 128;

/**
 * Caller-supplied package boundary rule disallowing direct internal edges from
 * any exact package identity in `sources` to any exact package identity in `targets`.
 */
export interface GoPackageBoundaryRule {
  readonly rule: string;
  readonly sources: readonly string[];
  readonly targets: readonly string[];
}

export type GoPackageBoundaryResult =
  | (ReturnType<typeof compareImportBoundaries> & { readonly status: 'complete' })
  | {
      readonly status: 'inconclusive';
      readonly diagnostics: readonly [{ readonly code: 'inconclusive' }];
      readonly evidenceCeiling: 'static_tool';
    };

interface NormalizedRule {
  readonly rule: string;
  readonly sources: ReadonlySet<string>;
  readonly targets: ReadonlySet<string>;
}

function inconclusive(): GoPackageBoundaryResult {
  return {
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
    evidenceCeiling: 'static_tool',
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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

function validRuleName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= RULE_NAME_LIMIT &&
    /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  );
}

function normalizeRules(rules: readonly GoPackageBoundaryRule[]): NormalizedRule[] | undefined {
  if (!Array.isArray(rules) || rules.length > RULE_LIMIT) return undefined;

  const seenRules = new Set<string>();
  const normalized: NormalizedRule[] = [];
  let membersSeen = 0;

  for (const entry of rules) {
    if (
      !isPlainRecord(entry) ||
      !validRuleName(entry.rule) ||
      seenRules.has(entry.rule) ||
      !Array.isArray(entry.sources) ||
      !Array.isArray(entry.targets) ||
      entry.sources.length === 0 ||
      entry.targets.length === 0 ||
      entry.sources.length > PACKAGE_LIMIT ||
      entry.targets.length > PACKAGE_LIMIT
    )
      return undefined;

    membersSeen += entry.sources.length + entry.targets.length;
    if (membersSeen > RULE_MEMBER_LIMIT) return undefined;

    const sources = new Set<string>();
    for (const source of entry.sources) {
      if (!validPath(source) || sources.has(source)) return undefined;
      sources.add(source);
    }

    const targets = new Set<string>();
    for (const target of entry.targets) {
      if (!validPath(target) || targets.has(target)) return undefined;
      targets.add(target);
    }

    seenRules.add(entry.rule);
    normalized.push({ rule: entry.rule, sources, targets });
  }

  return normalized.sort((a, b) => compareText(a.rule, b.rule));
}

function normalizeSnapshot(
  revision: GoImportRevision,
  rules: readonly NormalizedRule[],
): ImportBoundarySnapshot | undefined {
  if (
    !isPlainRecord(revision) ||
    !isPlainRecord(revision.inventory) ||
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
      !isPlainRecord(observation) ||
      !validPath(observation.importPath) ||
      packages.has(observation.importPath) ||
      !Array.isArray(observation.imports) ||
      (observation.error !== undefined && observation.error !== '')
    )
      return undefined;

    importsSeen += observation.imports.length;
    if (importsSeen > IMPORT_LIMIT) return undefined;
    if (!observation.imports.every(validPath)) return undefined;
    packages.set(observation.importPath, observation as unknown as GoPackageObservation);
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

  const modules: ImportModule[] = [];
  const violations: DependencyCruiserViolation[] = [];

  for (const modulePath of [...scope].sort(compareText)) {
    const observation = packages.get(modulePath)!;
    const edgeSet = new Set<string>();
    for (const target of observation.imports) {
      if (external.has(target)) continue;
      if (!scope.has(target)) return undefined;
      edgeSet.add(target);
    }
    const imports = [...edgeSet].sort(compareText);
    modules.push({ module: modulePath, imports });

    for (const rule of rules) {
      if (!rule.sources.has(modulePath)) continue;
      for (const target of imports) {
        if (!rule.targets.has(target)) continue;
        violations.push({ rule: rule.rule, source: modulePath, target });
        if (violations.length > VIOLATION_LIMIT) return undefined;
      }
    }
  }

  return {
    complete: true,
    modules,
    violations,
  };
}

/**
 * Checks explicit caller-supplied package boundary rules across two bounded,
 * decoded Go package inventories without inferring rules or executing `go list`.
 */
export function compareGoPackageBoundaries(input: {
  readonly base: GoImportRevision;
  readonly head: GoImportRevision;
  readonly rules: readonly GoPackageBoundaryRule[];
}): GoPackageBoundaryResult {
  if (!isPlainRecord(input)) return inconclusive();
  const rules = normalizeRules(input.rules);
  if (!rules) return inconclusive();

  const base = normalizeSnapshot(input.base, rules);
  const head = normalizeSnapshot(input.head, rules);
  if (!base || !head) return inconclusive();

  try {
    return { status: 'complete', ...compareImportBoundaries({ base, head }) };
  } catch {
    return inconclusive();
  }
}
