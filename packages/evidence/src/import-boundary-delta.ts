/**
 * Compares complete caller-normalized direct import inventories against
 * caller-supplied dependency-cruiser rule violations. It does not extract
 * imports, infer rules from directory names, execute a project configuration,
 * or verify provenance.
 */
export const IMPORT_BOUNDARY_DELTA_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const VIOLATION_LIMIT = 10000;
const NAME_LIMIT = 512;
const RULE_LIMIT = 128;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface DependencyCruiserViolation {
  readonly rule: string;
  readonly source: string;
  readonly target: string;
}

export interface ImportBoundarySnapshot {
  readonly complete: boolean;
  readonly modules: readonly ImportModule[];
  readonly violations: readonly DependencyCruiserViolation[];
}

export interface ImportBoundaryViolationDelta {
  readonly status: 'new' | 'persistent';
  readonly rule: string;
  readonly source: string;
  readonly target: string;
}

export interface ImportBoundaryDeltaResult {
  readonly validatorVersion: typeof IMPORT_BOUNDARY_DELTA_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly violations: readonly ImportBoundaryViolationDelta[];
}

type Graph = Map<string, Set<string>>;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validRuleName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= RULE_LIMIT &&
    /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  );
}

function normalizeModules(input: readonly ImportModule[]): Graph {
  if (!Array.isArray(input) || input.length > MODULE_LIMIT)
    throw new Error('invalid normalized input');
  const graph: Graph = new Map();
  let edges = 0;
  for (const record of input) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !validName(record.module) ||
      !Array.isArray(record.imports) ||
      graph.has(record.module)
    )
      throw new Error('invalid normalized input');
    edges += record.imports.length;
    if (edges > EDGE_LIMIT) throw new Error('invalid normalized input');
    const targets = new Set<string>();
    for (const target of record.imports) {
      if (!validName(target)) throw new Error('invalid normalized input');
      targets.add(target);
    }
    graph.set(record.module, targets);
  }
  for (const targets of graph.values())
    for (const target of targets)
      if (!graph.has(target)) throw new Error('invalid normalized input');
  return graph;
}

function normalizeSnapshot(
  snapshot: ImportBoundarySnapshot,
): Map<string, DependencyCruiserViolation> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    snapshot.complete !== true ||
    !Array.isArray(snapshot.violations) ||
    snapshot.violations.length > VIOLATION_LIMIT
  )
    throw new Error('invalid normalized input');
  const graph = normalizeModules(snapshot.modules);
  const violations = new Map<string, DependencyCruiserViolation>();
  for (const entry of snapshot.violations) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !validRuleName(entry.rule) ||
      !validName(entry.source) ||
      !validName(entry.target)
    )
      throw new Error('invalid normalized input');
    const targets = graph.get(entry.source);
    if (!targets || !targets.has(entry.target)) throw new Error('invalid normalized input');
    const key = `${entry.rule}\0${entry.source}\0${entry.target}`;
    if (!violations.has(key)) {
      violations.set(key, { rule: entry.rule, source: entry.source, target: entry.target });
    }
  }
  return violations;
}

export function compareImportBoundaries(input: {
  readonly base: ImportBoundarySnapshot;
  readonly head: ImportBoundarySnapshot;
}): ImportBoundaryDeltaResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const baseViolations = normalizeSnapshot(input.base);
  const headViolations = normalizeSnapshot(input.head);
  const violations: ImportBoundaryViolationDelta[] = [...headViolations.entries()]
    .map(([key, entry]): ImportBoundaryViolationDelta => ({
      status: baseViolations.has(key) ? 'persistent' : 'new',
      rule: entry.rule,
      source: entry.source,
      target: entry.target,
    }))
    .sort(
      (a, b) =>
        compareText(a.rule, b.rule) ||
        compareText(a.source, b.source) ||
        compareText(a.target, b.target),
    );
  return {
    validatorVersion: IMPORT_BOUNDARY_DELTA_VERSION,
    evidenceCeiling: 'static_tool',
    violations,
  };
}
