import {
  evaluateAriaGridCoordinateRanges,
  type AriaGridCellObservation,
  type AriaGridDimensions,
} from './aria-grid-coordinate-ranges.js';
import {
  mapAriaRuleEvidence,
  type AriaExecutionProvenance,
  type AriaLocation,
  type AriaObservation,
  type AriaRuleDiagnostic,
  type AriaRuleMapping,
} from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';

const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;
type Mappings = { readonly version: string; readonly rules: readonly AriaRuleMapping[] };

interface GridOwner extends AriaGridDimensions, AriaObservation {}
interface Cell extends AriaGridCellObservation {
  readonly cellId: string;
}

export interface AriaGridSnapshot {
  readonly complete: boolean;
  readonly grids: readonly GridOwner[];
  readonly cells: readonly Cell[];
}

interface AxisImpact {
  readonly axis: 'row' | 'column';
  readonly previousCount: number;
  readonly count: number;
  readonly index: number;
  readonly span: number;
}

export interface AriaGridDimensionImpact extends AriaRuleDiagnostic {
  readonly gridId: string;
  readonly cellId: string;
  readonly cellLocation: AriaLocation;
  readonly axes: readonly AxisImpact[];
}

function cellKey(cell: Cell): string {
  return JSON.stringify([cell.gridId, cell.cellId]);
}

function indexSnapshot(
  provenance: AriaExecutionProvenance,
  mappings: Mappings,
  snapshot: AriaGridSnapshot,
) {
  if (typeof snapshot?.complete !== 'boolean') throw new Error('invalid normalized input');
  // Validate the entire inventory, including unpaired entries. No cell lines are
  // marked changed to make the existing range checker emit diagnostics.
  evaluateAriaGridCoordinateRanges(provenance, mappings, snapshot.grids, snapshot.cells, []);
  const owners = mapAriaRuleEvidence(provenance, mappings, snapshot.grids);
  const grids = new Map(
    snapshot.grids.map((grid, i) => [grid.id, { grid, diagnostic: owners.diagnostics[i]! }]),
  );
  const cells = new Map<string, Cell>();
  for (const cell of snapshot.cells) {
    if (typeof cell.cellId !== 'string' || !IDENTIFIER.test(cell.cellId))
      throw new Error('invalid normalized input');
    const key = cellKey(cell);
    if (cells.has(key)) throw new Error('invalid normalized input');
    cells.set(key, cell);
  }
  return {
    grids,
    cells,
    validatorVersion: owners.validatorVersion,
    mappingVersion: owners.mappingVersion,
  };
}

function sameCoordinates(before: Cell, after: Cell): boolean {
  return (
    before.rowIndex === after.rowIndex &&
    before.columnIndex === after.columnIndex &&
    (before.rowSpan ?? 1) === (after.rowSpan ?? 1) &&
    (before.columnSpan ?? 1) === (after.columnSpan ?? 1)
  );
}

function affectedAxes(before: GridOwner, after: GridOwner, cell: Cell): AxisImpact[] {
  const axes: AxisImpact[] = [];
  for (const axis of ['row', 'column'] as const) {
    const previousCount = before[`${axis}Count`];
    const count = after[`${axis}Count`];
    const index = cell[`${axis}Index`];
    const span = cell[`${axis}Span`] ?? 1;
    if (index === undefined || count === -1 || previousCount === -1 || count >= previousCount)
      continue;
    // Same inclusive range as aria-grid-coordinate-ranges. Compare remaining
    // space on each side of the edit without ever forming index + span.
    if (span - 1 <= previousCount - index && span - 1 > count - index)
      axes.push({ axis, previousCount, count, index, span });
  }
  return axes;
}

function normalizedLocation(location: AriaLocation): AriaLocation {
  return { ...location, path: repositoryRelativePath(location.path, 'invalid_input') };
}

/** Compare complete caller-bound snapshots for effects on unchanged cell lines. */
export function evaluateAriaGridDimensionEditImpact(
  provenance: AriaExecutionProvenance,
  mappings: Mappings,
  base: AriaGridSnapshot,
  head: AriaGridSnapshot,
  changedFiles: readonly ChangedFile[],
) {
  const changed = indexChangedLines(changedFiles);
  const before = indexSnapshot(provenance, mappings, base);
  const after = indexSnapshot(provenance, mappings, head);
  const { validatorVersion, mappingVersion } = after;
  const diagnostics: AriaGridDimensionImpact[] = [];
  const complete = base.complete && head.complete;
  if (!complete) return { validatorVersion, mappingVersion, complete, diagnostics };

  const mappedCells = mapAriaRuleEvidence(provenance, mappings, head.cells);
  for (const [i, cell] of head.cells.entries()) {
    if (cell.gridId === null) continue;
    const previous = before.cells.get(cellKey(cell));
    if (!previous || !sameCoordinates(previous, cell)) continue;

    // A resolved grid ID must exist in its snapshot after range validation.
    const priorOwner = before.grids.get(cell.gridId)!;
    const owner = after.grids.get(cell.gridId)!;
    const location = normalizedLocation(owner.diagnostic.location);
    if (matchChange(changed, location.path, location.line) !== 'changed_line') continue;
    const cellLocation = normalizedLocation(mappedCells.diagnostics[i]!.location);
    if (matchChange(changed, cellLocation.path, cellLocation.line) === 'changed_line') continue;

    const axes = affectedAxes(priorOwner.grid, owner.grid, cell);
    if (axes.length === 0) continue;
    diagnostics.push({
      ...owner.diagnostic,
      location,
      gridId: cell.gridId,
      cellId: cell.cellId,
      cellLocation,
      axes,
    });
  }
  diagnostics.sort((a, b) => {
    if (a.gridId !== b.gridId) return a.gridId < b.gridId ? -1 : 1;
    return a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0;
  });
  return { validatorVersion, mappingVersion, complete, diagnostics };
}
