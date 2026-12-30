import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import type {
  AriaExecutionProvenance,
  AriaObservation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';

const MAX_ITEMS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

/** A declared ARIA grid size; -1 means that the total is unknown or dynamic. */
export interface AriaGridDimensions {
  readonly id: string;
  readonly rowCount: number;
  readonly columnCount: number;
}

/** Resolved cell coordinates and spans, bound to an explicitly identified grid. */
export interface AriaGridCellObservation extends AriaObservation {
  readonly gridId: string | null;
  readonly rowIndex?: number;
  readonly columnIndex?: number;
  readonly rowSpan?: number;
  readonly columnSpan?: number;
}

function count(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function total(value: unknown): value is number {
  return value === -1 || count(value);
}

function validGridId(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validCoordinate(value: unknown): value is number | undefined {
  return value === undefined || count(value);
}

function exceeds(index: number | undefined, span: number | undefined, dimension: number): boolean {
  if (index === undefined || index > dimension) return index !== undefined;
  const resolvedSpan = span ?? 1;
  // Subtraction avoids overflowing when the index and span are safe integers.
  return resolvedSpan - 1 > dimension - index;
}

/** Maps confirmed changed-line cell ranges; this helper does not inspect a DOM or run a checker. */
export function evaluateAriaGridCoordinateRanges(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  grids: readonly AriaGridDimensions[],
  observations: readonly AriaGridCellObservation[],
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: string;
  readonly mappingVersion: string;
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly inconclusive: number;
  readonly unchanged: number;
} {
  if (
    !Array.isArray(grids) ||
    grids.length > MAX_ITEMS ||
    !Array.isArray(observations) ||
    observations.length > MAX_ITEMS ||
    !Array.isArray(changedFiles)
  )
    throw new Error('invalid normalized input');

  const gridById = new Map<string, AriaGridDimensions>();
  for (let i = 0; i < grids.length; i++) {
    if (!Object.hasOwn(grids, i)) throw new Error('invalid normalized input');
    const grid = grids[i];
    if (!grid || !validGridId(grid.id) || !total(grid.rowCount) || !total(grid.columnCount))
      throw new Error('invalid normalized input');
    if (gridById.has(grid.id)) throw new Error('invalid normalized input');
    gridById.set(grid.id, grid);
  }

  // Reuse the established validator for rules, provenance and source locations.
  mapAriaRuleEvidence(provenance, mappings, observations);
  const changed = indexChangedLines(changedFiles);
  const failures: AriaObservation[] = [];
  let inconclusive = 0;
  let unchanged = 0;

  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid normalized input');
    const observation = observations[i];
    if (
      !observation ||
      !(observation.gridId === null || validGridId(observation.gridId)) ||
      !validCoordinate(observation.rowIndex) ||
      !validCoordinate(observation.columnIndex) ||
      !validCoordinate(observation.rowSpan) ||
      !validCoordinate(observation.columnSpan)
    )
      throw new Error('invalid normalized input');
    if (observation.gridId === null) {
      inconclusive++;
      continue;
    }
    const grid = gridById.get(observation.gridId);
    if (!grid) throw new Error('invalid normalized input');
    const locationPath = repositoryRelativePath(observation.location.path, 'invalid_input');
    const changedLine = matchChange(changed, locationPath, observation.location.line);
    if (changedLine !== 'changed_line') {
      unchanged++;
      continue;
    }

    const rowKnown = grid.rowCount !== -1;
    const columnKnown = grid.columnCount !== -1;
    const rowResolved = observation.rowIndex !== undefined;
    const columnResolved = observation.columnIndex !== undefined;
    if (!rowKnown || !rowResolved || !columnKnown || !columnResolved) inconclusive++;

    const rowOut = rowKnown && exceeds(observation.rowIndex, observation.rowSpan, grid.rowCount);
    const columnOut =
      columnKnown && exceeds(observation.columnIndex, observation.columnSpan, grid.columnCount);
    if (rowOut || columnOut)
      failures.push({ ...observation, location: { ...observation.location, path: locationPath } });
  }

  const mapped = mapAriaRuleEvidence(provenance, mappings, failures);
  return { ...mapped, inconclusive, unchanged };
}
