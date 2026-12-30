import { compareImportCycles, type ImportModule, type ImportCycle } from './import-cycle-delta.js';

/** Adapts an explicitly normalized subset of a decoded dependency-cruiser report. */
export const DEPENDENCY_CRUISER_INVENTORY_VERSION = '1.0.0';
const FILE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const PATH_LIMIT = 512;

export interface DependencyCruiserDependency {
  /** `local` edges must resolve to a member of repositoryFiles. */
  readonly kind: 'local' | 'external';
  readonly resolved?: string;
}

export interface DependencyCruiserReportModule {
  readonly source: string;
  readonly dependencies: readonly DependencyCruiserDependency[];
}

export interface DependencyCruiserReportInput {
  /** Exact repository-relative file inventory for this snapshot. */
  readonly repositoryFiles: readonly string[];
  /** Decoded report records projected into the documented subset above. */
  readonly modules: readonly DependencyCruiserReportModule[];
  /** Caller states whether dependency-cruiser's extraction completed without truncation. */
  readonly extractionComplete: boolean;
}

export type DependencyCruiserIncompleteReason =
  | 'extraction_incomplete'
  | 'missing_report_module'
  | 'unresolved_local_dependency'
  | 'local_target_not_in_repository';

export interface DependencyCruiserInventory {
  readonly adapterVersion: typeof DEPENDENCY_CRUISER_INVENTORY_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly complete: boolean;
  readonly incompleteReasons: readonly DependencyCruiserIncompleteReason[];
  readonly modules: readonly ImportModule[];
}

export interface DependencyCruiserCycleComparison {
  readonly evidenceCeiling: 'static_tool';
  readonly complete: boolean;
  readonly incompleteReasons: {
    readonly base: readonly DependencyCruiserIncompleteReason[];
    readonly head: readonly DependencyCruiserIncompleteReason[];
  };
  readonly cycles: readonly ImportCycle[];
}

const invalid = (): never => {
  throw new Error('invalid dependency-cruiser inventory');
};
const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++)
    if (!Object.prototype.hasOwnProperty.call(value, index)) return false;
  return true;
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

export function normalizeDependencyCruiserInventory(
  input: DependencyCruiserReportInput,
): DependencyCruiserInventory {
  if (
    !isRecord(input) ||
    typeof input.extractionComplete !== 'boolean' ||
    !isDenseArray(input.repositoryFiles) ||
    input.repositoryFiles.length > FILE_LIMIT ||
    !isDenseArray(input.modules) ||
    input.modules.length > FILE_LIMIT
  )
    return invalid();

  const repositoryFiles = new Set<string>();
  for (const file of input.repositoryFiles) {
    if (!validPath(file) || repositoryFiles.has(file)) return invalid();
    repositoryFiles.add(file);
  }

  const reportModules = new Map<string, readonly unknown[]>();
  let edgeCount = 0;
  for (const entry of input.modules) {
    if (!isRecord(entry) || !validPath(entry['source']) || !isDenseArray(entry['dependencies']))
      return invalid();
    if (reportModules.has(entry['source'])) return invalid();
    edgeCount += entry['dependencies'].length;
    if (edgeCount > EDGE_LIMIT) return invalid();
    reportModules.set(entry['source'], entry['dependencies']);
  }

  const reasons = new Set<DependencyCruiserIncompleteReason>();
  if (!input.extractionComplete) reasons.add('extraction_incomplete');
  for (const file of repositoryFiles)
    if (!reportModules.has(file)) reasons.add('missing_report_module');
  for (const source of reportModules.keys()) if (!repositoryFiles.has(source)) return invalid();

  const modules: ImportModule[] = [];
  for (const file of [...repositoryFiles].sort(compareNames)) {
    const dependencies = reportModules.get(file) ?? [];
    const imports = new Set<string>();
    for (const rawDependency of dependencies) {
      if (!isRecord(rawDependency)) return invalid();
      const kind = rawDependency['kind'];
      if (kind !== 'local' && kind !== 'external') return invalid();
      if (kind === 'external') continue;
      const target = rawDependency['resolved'];
      if (target === undefined) {
        reasons.add('unresolved_local_dependency');
        continue;
      }
      if (!validPath(target)) return invalid();
      if (!repositoryFiles.has(target)) {
        reasons.add('local_target_not_in_repository');
        continue;
      }
      imports.add(target);
    }
    modules.push({ module: file, imports: [...imports].sort(compareNames) });
  }

  const order: DependencyCruiserIncompleteReason[] = [
    'extraction_incomplete',
    'missing_report_module',
    'unresolved_local_dependency',
    'local_target_not_in_repository',
  ];
  const incompleteReasons = order.filter((reason) => reasons.has(reason));
  return {
    adapterVersion: DEPENDENCY_CRUISER_INVENTORY_VERSION,
    evidenceCeiling: 'static_tool',
    complete: incompleteReasons.length === 0,
    incompleteReasons,
    modules,
  };
}

/** Compares snapshots only when both decoded inventories are complete. */
export function compareDependencyCruiserImportCycles(input: {
  readonly base: DependencyCruiserReportInput;
  readonly head: DependencyCruiserReportInput;
}): DependencyCruiserCycleComparison {
  if (!isRecord(input)) return invalid();
  const base = normalizeDependencyCruiserInventory(input.base);
  const head = normalizeDependencyCruiserInventory(input.head);
  const complete = base.complete && head.complete;
  return {
    evidenceCeiling: 'static_tool',
    complete,
    incompleteReasons: { base: base.incompleteReasons, head: head.incompleteReasons },
    cycles: complete ? compareImportCycles({ base: base.modules, head: head.modules }).cycles : [],
  };
}
