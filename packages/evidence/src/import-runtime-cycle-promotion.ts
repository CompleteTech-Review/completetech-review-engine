import { compareImportCycles, type ImportCycle, type ImportModule } from './import-cycle-delta.js';

/** Detects runtime cycles created by value references in complete offline inventories. */
export const IMPORT_RUNTIME_CYCLE_PROMOTION_VERSION = '1.0.0';

const MODULE_LIMIT = 1_000;
const EDGE_LIMIT = 10_000;
const STRING_LIMIT = 512;
const MAX_COORDINATE = 1_000_000;

export interface ImportRuntimeReference {
  readonly importer: string;
  readonly target: string;
  readonly usage: 'type' | 'value';
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface ImportRuntimeSnapshot {
  readonly modules: readonly string[];
  readonly edges: readonly ImportRuntimeReference[];
}

export interface ImportRuntimeCyclePromotionInput {
  readonly base: ImportRuntimeSnapshot;
  readonly head: ImportRuntimeSnapshot;
}

export interface PromotedRuntimeEdge {
  readonly importer: string;
  readonly target: string;
  readonly locations: readonly {
    readonly file: string;
    readonly line: number;
    readonly column?: number;
  }[];
}

export interface ImportRuntimeCyclePromotion {
  readonly status: ImportCycle['status'];
  readonly modules: readonly string[];
  readonly witness: readonly string[];
  readonly promotedEdges: readonly PromotedRuntimeEdge[];
}

export interface ImportRuntimeCyclePromotionResult {
  readonly adapterVersion: typeof IMPORT_RUNTIME_CYCLE_PROMOTION_VERSION;
  readonly validatorVersion: ReturnType<typeof compareImportCycles>['validatorVersion'];
  readonly evidenceCeiling: 'static_tool';
  readonly cycles: readonly ImportRuntimeCyclePromotion[];
}

type NormalizedSnapshot = {
  readonly graph: ImportModule[];
  readonly usages: Map<string, { type: boolean; value: boolean }>;
  readonly locations: Map<string, Map<string, { file: string; line: number; column?: number }>>;
};

const invalid = (): never => {
  throw new Error('invalid import runtime cycle promotion input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (a: string, b: string): string => `${a}\0${b}`;

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= STRING_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalize(snapshot: unknown): NormalizedSnapshot {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return invalid();
  const raw = snapshot as Record<string, unknown>;
  if (
    !Array.isArray(raw['modules']) ||
    raw['modules'].length > MODULE_LIMIT ||
    !Array.isArray(raw['edges']) ||
    raw['edges'].length > EDGE_LIMIT
  )
    return invalid();
  const modules = raw['modules'] as unknown[];
  const moduleSet = new Set<string>();
  for (const module of modules) {
    if (!validName(module) || moduleSet.has(module)) return invalid();
    moduleSet.add(module);
  }
  const usages = new Map<string, { type: boolean; value: boolean }>();
  const locations = new Map<string, Map<string, { file: string; line: number; column?: number }>>();
  for (const edge of raw['edges'] as unknown[]) {
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) return invalid();
    const record = edge as Record<string, unknown>;
    const importer = record['importer'];
    const target = record['target'];
    const usage = record['usage'];
    const file = record['file'];
    const line = record['line'];
    const column = record['column'];
    if (
      !validName(importer) ||
      !validName(target) ||
      !moduleSet.has(importer) ||
      !moduleSet.has(target) ||
      (usage !== 'type' && usage !== 'value') ||
      !validName(file) ||
      !Number.isSafeInteger(line) ||
      (line as number) < 1 ||
      (line as number) > MAX_COORDINATE ||
      (column !== undefined &&
        (!Number.isSafeInteger(column) ||
          (column as number) < 1 ||
          (column as number) > MAX_COORDINATE))
    )
      return invalid();
    const edgeKey = key(importer, target);
    const flags = usages.get(edgeKey) ?? { type: false, value: false };
    flags[usage] = true;
    usages.set(edgeKey, flags);
    let sites = locations.get(edgeKey);
    if (!sites) {
      sites = new Map();
      locations.set(edgeKey, sites);
    }
    const location =
      column === undefined
        ? { file, line: line as number }
        : { file, line: line as number, column: column as number };
    sites.set(`${file}\0${line}\0${column ?? ''}`, location);
  }
  const graph = [...moduleSet].sort(cmp).map((module) => ({
    module,
    imports: [...usages]
      .filter(([edgeKey, flags]) => edgeKey.startsWith(`${module}\0`) && flags.value)
      .map(([edgeKey]) => edgeKey.slice(module.length + 1))
      .sort(cmp),
  }));
  return { graph, usages, locations };
}

/** No parser or language inference is run; usage kinds and coordinates come from the caller. */
export function analyzeImportRuntimeCyclePromotions(
  input: ImportRuntimeCyclePromotionInput,
): ImportRuntimeCyclePromotionResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const base = normalize(input.base);
  const head = normalize(input.head);
  const delta = compareImportCycles({ base: base.graph, head: head.graph });
  const cycles = delta.cycles.map((cycle) => {
    const members = new Set(cycle.modules);
    const promotedEdges: PromotedRuntimeEdge[] = [];
    if (cycle.status === 'new') {
      for (const [edgeKey, headUsage] of head.usages) {
        const [importer, target] = edgeKey.split('\0') as [string, string];
        const baseUsage = base.usages.get(edgeKey);
        if (
          members.has(importer) &&
          members.has(target) &&
          headUsage.value &&
          baseUsage?.type &&
          !baseUsage.value
        ) {
          const sites = [...(head.locations.get(edgeKey)?.values() ?? [])].sort(
            (a, b) => cmp(a.file, b.file) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0),
          );
          promotedEdges.push({ importer, target, locations: sites });
        }
      }
      promotedEdges.sort((a, b) => cmp(a.importer, b.importer) || cmp(a.target, b.target));
    }
    return { ...cycle, promotedEdges };
  });
  return {
    adapterVersion: IMPORT_RUNTIME_CYCLE_PROMOTION_VERSION,
    validatorVersion: delta.validatorVersion,
    evidenceCeiling: 'static_tool',
    cycles,
  };
}
