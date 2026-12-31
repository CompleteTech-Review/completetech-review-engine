import type {
  ImportRuntimeSnapshot,
  PromotedRuntimeEdge,
} from './import-runtime-cycle-promotion.js';

export const RUNTIME_IMPORT_ENTRYPOINT_EXPOSURE_VERSION = '1.0.0';

const MODULE_LIMIT = 1_000;
const EDGE_LIMIT = 10_000;
const OUTPUT_LIMIT = 1_000_000;

export interface RuntimeImportEntrypointSnapshot extends ImportRuntimeSnapshot {
  readonly complete: boolean;
  readonly entrypoints: readonly string[];
}

export interface RuntimeImportEntrypointExposureInput {
  readonly base: RuntimeImportEntrypointSnapshot;
  readonly head: RuntimeImportEntrypointSnapshot;
}

export interface RuntimeImportEntrypointExposure {
  readonly entrypoint: string;
  readonly target: string;
  readonly witness: readonly string[];
  readonly promotedEdges: readonly PromotedRuntimeEdge[];
}

export interface RuntimeImportEntrypointExposureResult {
  readonly adapterVersion: typeof RUNTIME_IMPORT_ENTRYPOINT_EXPOSURE_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ('incomplete-input' | 'output-limit')[];
  readonly exposures: readonly RuntimeImportEntrypointExposure[];
}

type Location = PromotedRuntimeEdge['locations'][number];
// An empty site map means the pair exists but has only type references.
type Inventory = Map<string, Map<string, Map<string, Location>>>;
type Step = { importer: string; target: string; promotion?: PromotedRuntimeEdge };
type Graph = Map<string, Step[]>;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function invalid(): never {
  throw new Error('invalid runtime import entrypoint exposure input');
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validCoordinate(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= 1_000_000;
}

function normalize(snapshot: RuntimeImportEntrypointSnapshot): Inventory {
  const { modules, edges, entrypoints } = snapshot;
  if (
    !Array.isArray(modules) ||
    modules.length > MODULE_LIMIT ||
    !Array.isArray(edges) ||
    edges.length > EDGE_LIMIT ||
    !Array.isArray(entrypoints) ||
    entrypoints.length > MODULE_LIMIT
  )
    return invalid();

  const inventory: Inventory = new Map();
  for (const module of modules) {
    if (!validName(module) || inventory.has(module)) return invalid();
    inventory.set(module, new Map());
  }
  for (const entry of entrypoints) {
    if (!inventory.has(entry)) return invalid();
  }
  for (const edge of edges) {
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) return invalid();
    const { importer, target, usage, file, line, column } = edge;
    const imports = inventory.get(importer);
    if (
      !imports ||
      !inventory.has(target) ||
      (usage !== 'type' && usage !== 'value') ||
      !validName(file) ||
      !validCoordinate(line) ||
      (column !== undefined && !validCoordinate(column))
    )
      return invalid();

    let sites = imports.get(target);
    if (!sites) {
      sites = new Map();
      imports.set(target, sites);
    }
    if (usage === 'value') {
      sites.set(
        `${file}\0${line}\0${column ?? ''}`,
        column === undefined ? { file, line } : { file, line, column },
      );
    }
  }
  return inventory;
}

function runtimeGraph(inventory: Inventory, base: Inventory): Graph {
  const graph: Graph = new Map();
  for (const [importer, imports] of inventory) {
    const steps: Step[] = [];
    for (const [target, sites] of imports) {
      const prior = base.get(importer)?.get(target);
      // Exclude additions even on the prefix or suffix of a promoted route.
      if (!prior || sites.size === 0) continue;
      const step: Step = { importer, target };
      if (prior.size === 0) {
        const locations = [...sites.values()].sort(
          (a, b) =>
            compareText(a.file, b.file) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0),
        );
        step.promotion = { importer, target, locations };
      }
      steps.push(step);
    }
    graph.set(
      importer,
      steps.sort((a, b) => compareText(a.target, b.target)),
    );
  }
  return graph;
}

function shortestPaths(graph: Graph, entrypoint: string): Map<string, Step | null> {
  const previous = new Map<string, Step | null>([[entrypoint, null]]);
  const queue = [entrypoint];
  for (const module of queue) {
    for (const step of graph.get(module)!) {
      if (previous.has(step.target)) continue;
      previous.set(step.target, step);
      queue.push(step.target);
    }
  }
  return previous;
}

const metadata = {
  adapterVersion: RUNTIME_IMPORT_ENTRYPOINT_EXPOSURE_VERSION,
  evidenceCeiling: 'static_tool',
} as const;

function inconclusive(
  reason: RuntimeImportEntrypointExposureResult['diagnostics'][number],
): RuntimeImportEntrypointExposureResult {
  return { ...metadata, status: 'inconclusive', diagnostics: [reason], exposures: [] };
}

/** Compare caller-supplied static inventories without inferring usage or executing code. */
export function compareRuntimeImportEntrypointExposure(
  input: RuntimeImportEntrypointExposureInput,
): RuntimeImportEntrypointExposureResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  for (const snapshot of [input.base, input.head]) {
    if (
      !snapshot ||
      typeof snapshot !== 'object' ||
      Array.isArray(snapshot) ||
      typeof snapshot.complete !== 'boolean'
    )
      return invalid();
  }
  if (!input.base.complete || !input.head.complete) return inconclusive('incomplete-input');

  const base = normalize(input.base);
  const head = normalize(input.head);
  const before = runtimeGraph(base, base);
  const after = runtimeGraph(head, base);
  const entries = new Set(input.base.entrypoints);
  const retained = [...new Set(input.head.entrypoints)]
    .filter((entry) => entries.has(entry))
    .sort(compareText);
  const exposures: RuntimeImportEntrypointExposure[] = [];
  let remaining = OUTPUT_LIMIT;

  for (const entrypoint of retained) {
    const prior = shortestPaths(before, entrypoint);
    const current = shortestPaths(after, entrypoint);
    // Every new destination must cross a promotion since all other steps existed
    // at runtime in base. A single BFS predecessor per module therefore suffices.
    for (const target of [...current.keys()].sort(compareText)) {
      if (prior.has(target)) continue;
      const witness = [target];
      const promotedEdges: PromotedRuntimeEdge[] = [];
      remaining--;
      for (let step = current.get(target); step; step = current.get(step.importer)) {
        witness.push(step.importer);
        remaining--;
        if (step.promotion) {
          promotedEdges.push(step.promotion);
          remaining -= step.promotion.locations.length;
        }
        if (remaining < 0) return inconclusive('output-limit');
      }
      exposures.push({
        entrypoint,
        target,
        witness: witness.reverse(),
        promotedEdges: promotedEdges.reverse(),
      });
    }
  }
  return { ...metadata, status: 'complete', diagnostics: [], exposures };
}
