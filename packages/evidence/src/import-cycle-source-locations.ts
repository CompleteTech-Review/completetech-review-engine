import {
  compareImportCycles,
  type IMPORT_CYCLE_DELTA_VERSION,
  type ImportCycle,
  type ImportModule,
} from './import-cycle-delta.js';

/**
 * Connects `compareImportCycles` witnesses to a separately supplied inventory
 * of caller-resolved import source locations for the head revision.
 *
 * This internal offline helper never resolves imports from filenames,
 * recalculates cycle detection, parses source code, or claims sandbox
 * execution.
 */
export const IMPORT_CYCLE_SOURCE_LOCATIONS_VERSION = '1.0.0';

const INVENTORY_LIMIT = 10_000;
const STRING_LIMIT = 512;
const REVISION_LIMIT = 128;
const MAX_LINE = 1_000_000;
const MAX_COLUMN = 1_000_000;

export interface ResolvedImportLocationRecord {
  readonly importer: string;
  readonly target: string;
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface ImportSourceLocationInventory {
  readonly revision: string;
  readonly records: readonly ResolvedImportLocationRecord[];
}

export interface ImportCycleSourceLocationsInput {
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
  readonly headRevision: string;
  readonly inventory: ImportSourceLocationInventory;
}

export interface ImportSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export type ImportLocationGapReason = 'stale_inventory' | 'no_matching_site';

export type ImportLocationCoverage = 'complete' | 'partial' | 'missing';

export interface ImportCycleWitnessEdge {
  readonly from: string;
  readonly to: string;
  readonly addedSinceBase: boolean;
  readonly locations: readonly ImportSourceLocation[];
  readonly locationStatus: 'located' | 'missing';
  readonly gapReason: ImportLocationGapReason | null;
}

export interface LocatedImportCycle {
  readonly status: ImportCycle['status'];
  readonly modules: readonly string[];
  readonly witness: readonly string[];
  readonly edges: readonly ImportCycleWitnessEdge[];
  readonly locationCoverage: ImportLocationCoverage;
}

export interface ImportCycleSourceLocationsResult {
  readonly adapterVersion: typeof IMPORT_CYCLE_SOURCE_LOCATIONS_VERSION;
  readonly validatorVersion: typeof IMPORT_CYCLE_DELTA_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly headRevision: string;
  readonly inventoryRevision: string;
  readonly inventoryStatus: 'current' | 'stale';
  readonly locationCoverage: ImportLocationCoverage;
  readonly cycles: readonly LocatedImportCycle[];
}

const invalid = (): never => {
  throw new Error('invalid import cycle source location input');
};

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) return false;
  }
  return true;
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= STRING_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validRevision(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= REVISION_LIMIT &&
    /^[A-Za-z0-9_./:-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validPositiveInt(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;
}

function coverageForCounts(totalEdges: number, locatedEdges: number): ImportLocationCoverage {
  if (totalEdges === 0 || locatedEdges === totalEdges) return 'complete';
  if (locatedEdges === 0) return 'missing';
  return 'partial';
}

function compareLocations(a: ImportSourceLocation, b: ImportSourceLocation): number {
  const fileCmp = compareStrings(a.file, b.file);
  if (fileCmp !== 0) return fileCmp;
  if (a.line !== b.line) return a.line - b.line;
  const colA = a.column ?? 0;
  const colB = b.column ?? 0;
  return colA - colB;
}

function edgeKey(importer: string, target: string): string {
  return `${importer}\0${target}`;
}

function locationKey(location: ImportSourceLocation): string {
  return `${location.file}\0${location.line}\0${location.column ?? ''}`;
}

/**
 * Attaches caller-resolved import source locations to each witness edge
 * reported by `compareImportCycles` without re-running cycle detection or
 * inferring module names from file paths.
 */
export function locateImportCycleSources(
  input: ImportCycleSourceLocationsInput,
): ImportCycleSourceLocationsResult {
  if (!isRecord(input)) return invalid();

  const headRevision = input['headRevision'];
  const inventory = input['inventory'];

  if (!validRevision(headRevision)) return invalid();
  if (!isRecord(inventory)) return invalid();

  const inventoryRevision = inventory['revision'];
  const rawRecords = inventory['records'];

  if (!validRevision(inventoryRevision)) return invalid();
  if (!isDenseArray(rawRecords) || rawRecords.length > INVENTORY_LIMIT) return invalid();

  const normalizedRecords: Array<{
    readonly importer: string;
    readonly target: string;
    readonly location: ImportSourceLocation;
  }> = [];

  for (const record of rawRecords) {
    if (!isRecord(record)) return invalid();
    const importer = record['importer'];
    const target = record['target'];
    const file = record['file'];
    const line = record['line'];
    const column = record['column'];

    if (!validName(importer) || !validName(target) || !validName(file)) return invalid();
    if (!validPositiveInt(line, MAX_LINE)) return invalid();
    if (column !== undefined && !validPositiveInt(column, MAX_COLUMN)) return invalid();

    const location: ImportSourceLocation =
      column !== undefined ? { file, line, column } : { file, line };
    normalizedRecords.push({ importer, target, location });
  }

  const delta = compareImportCycles({
    base: input['base'] as readonly ImportModule[],
    head: input['head'] as readonly ImportModule[],
  });

  const baseEdges = new Map<string, Set<string>>();
  for (const mod of input['base'] as readonly ImportModule[]) {
    baseEdges.set(mod.module, new Set<string>(mod.imports));
  }

  const stale = inventoryRevision !== headRevision;
  const inventoryStatus = stale ? 'stale' : 'current';

  const locationsByEdge = new Map<string, Map<string, ImportSourceLocation>>();
  if (!stale) {
    for (const record of normalizedRecords) {
      const key = edgeKey(record.importer, record.target);
      let sites = locationsByEdge.get(key);
      if (!sites) {
        sites = new Map<string, ImportSourceLocation>();
        locationsByEdge.set(key, sites);
      }
      sites.set(locationKey(record.location), record.location);
    }
  }

  let totalEdges = 0;
  let totalLocatedEdges = 0;

  const cycles: LocatedImportCycle[] = delta.cycles.map((cycle) => {
    const edges: ImportCycleWitnessEdge[] = [];
    let cycleLocatedEdges = 0;

    for (let i = 0; i + 1 < cycle.witness.length; i++) {
      const from = cycle.witness[i]!;
      const to = cycle.witness[i + 1]!;
      const addedSinceBase = !(baseEdges.get(from)?.has(to) ?? false);
      const matched = stale
        ? []
        : [...(locationsByEdge.get(edgeKey(from, to))?.values() ?? [])].sort(compareLocations);

      const located = matched.length > 0;
      if (located) cycleLocatedEdges += 1;

      edges.push({
        from,
        to,
        addedSinceBase,
        locations: matched,
        locationStatus: located ? 'located' : 'missing',
        gapReason: located ? null : stale ? 'stale_inventory' : 'no_matching_site',
      });
    }

    totalEdges += edges.length;
    totalLocatedEdges += cycleLocatedEdges;

    return {
      status: cycle.status,
      modules: cycle.modules,
      witness: cycle.witness,
      edges,
      locationCoverage: coverageForCounts(edges.length, cycleLocatedEdges),
    };
  });

  return {
    adapterVersion: IMPORT_CYCLE_SOURCE_LOCATIONS_VERSION,
    validatorVersion: delta.validatorVersion,
    evidenceCeiling: delta.evidenceCeiling,
    headRevision,
    inventoryRevision,
    inventoryStatus,
    locationCoverage: coverageForCounts(totalEdges, totalLocatedEdges),
    cycles,
  };
}
