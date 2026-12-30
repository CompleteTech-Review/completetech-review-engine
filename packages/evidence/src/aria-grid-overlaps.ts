import { repositoryRelativePath } from './changed-lines.js';
import type { AriaLocation, AriaObservation } from './aria-rule-evidence.js';

const MAX_ITEMS = 1000;
const DEFAULT_MAX_DIAGNOSTICS = 100;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

/** A declared grid size; -1 means that the total is unknown or dynamic. */
export interface AriaOverlapGrid {
  readonly id: string;
  readonly rowCount: number;
  readonly columnCount: number;
}

/** Caller-normalized one-based coordinates and spans for one explicitly owned cell. */
export interface AriaOverlapCellObservation extends AriaObservation {
  readonly gridId: string | null;
  readonly rowIndex?: number;
  readonly columnIndex?: number;
  readonly rowSpan?: number;
  readonly columnSpan?: number;
}

export interface AriaGridOverlapDiagnostic {
  readonly gridId: string;
  readonly first: { readonly rule: string; readonly location: AriaLocation };
  readonly second: { readonly rule: string; readonly location: AriaLocation };
  readonly coordinate: { readonly rowIndex: number; readonly columnIndex: number };
  readonly evidenceLevel: 'static_tool';
}

function positive(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}
function total(value: unknown): value is number {
  return value === -1 || positive(value);
}
function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}
function coordinate(value: unknown): value is number | undefined {
  return value === undefined || positive(value);
}
function validLocation(value: unknown): value is AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const loc = value as AriaLocation;
  try {
    repositoryRelativePath(loc.path, 'invalid_input');
  } catch {
    return false;
  }
  return (
    typeof loc.path === 'string' &&
    loc.path.length <= 512 &&
    positive(loc.line) &&
    (loc.column === undefined || positive(loc.column)) &&
    (loc.endLine === undefined || (positive(loc.endLine) && loc.endLine >= loc.line)) &&
    (loc.endColumn === undefined ||
      (positive(loc.endColumn) &&
        loc.endLine !== undefined &&
        (loc.endLine > loc.line || loc.column === undefined || loc.endColumn >= loc.column)))
  );
}
function stableKey(cell: AriaOverlapCellObservation): string {
  return JSON.stringify([
    cell.gridId,
    cell.rowIndex,
    cell.columnIndex,
    cell.rowSpan ?? 1,
    cell.columnSpan ?? 1,
    cell.location.path,
    cell.location.line,
    cell.location.column,
    cell.location.endLine,
    cell.location.endColumn,
    cell.rule,
  ]);
}
function end(start: number, span: number | undefined): bigint {
  return BigInt(start) + BigInt(span ?? 1) - 1n;
}
function witnessCoordinate(
  a: AriaOverlapCellObservation,
  b: AriaOverlapCellObservation,
): { readonly rowIndex: number; readonly columnIndex: number } | undefined {
  if (
    a.rowIndex === undefined ||
    a.columnIndex === undefined ||
    b.rowIndex === undefined ||
    b.columnIndex === undefined
  )
    return undefined;
  const rowIndex = Math.max(a.rowIndex, b.rowIndex);
  const columnIndex = Math.max(a.columnIndex, b.columnIndex);
  if (
    BigInt(rowIndex) > end(a.rowIndex, a.rowSpan) ||
    BigInt(rowIndex) > end(b.rowIndex, b.rowSpan) ||
    BigInt(columnIndex) > end(a.columnIndex, a.columnSpan) ||
    BigInt(columnIndex) > end(b.columnIndex, b.columnSpan)
  )
    return undefined;
  return { rowIndex, columnIndex };
}

/** Detects intersections among normalized rectangles without expanding covered coordinates. */
export function evaluateAriaGridOverlaps(
  grids: readonly AriaOverlapGrid[],
  observations: readonly AriaOverlapCellObservation[],
  maxDiagnostics = DEFAULT_MAX_DIAGNOSTICS,
): {
  readonly validatorVersion: '1.0.0';
  readonly diagnostics: readonly AriaGridOverlapDiagnostic[];
  readonly incomplete: boolean;
  readonly unresolvedPlacement: number;
} {
  if (
    !Array.isArray(grids) ||
    grids.length > MAX_ITEMS ||
    !Array.isArray(observations) ||
    observations.length > MAX_ITEMS ||
    !Number.isSafeInteger(maxDiagnostics) ||
    maxDiagnostics < 0 ||
    maxDiagnostics > MAX_ITEMS
  )
    throw new Error('invalid normalized input');

  const gridIds = new Set<string>();
  for (let i = 0; i < grids.length; i++) {
    if (!Object.hasOwn(grids, i)) throw new Error('invalid normalized input');
    const grid = grids[i];
    if (
      !grid ||
      !validIdentifier(grid.id) ||
      !total(grid.rowCount) ||
      !total(grid.columnCount) ||
      gridIds.has(grid.id)
    )
      throw new Error('invalid normalized input');
    gridIds.add(grid.id);
  }

  const cells: AriaOverlapCellObservation[] = [];
  let unresolvedPlacement = 0;
  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid normalized input');
    const observation = observations[i];
    if (
      !observation ||
      !validIdentifier(observation.rule) ||
      !(observation.gridId === null || validIdentifier(observation.gridId)) ||
      !validLocation(observation.location) ||
      !coordinate(observation.rowIndex) ||
      !coordinate(observation.columnIndex) ||
      !coordinate(observation.rowSpan) ||
      !coordinate(observation.columnSpan)
    )
      throw new Error('invalid normalized input');
    if (observation.gridId !== null && !gridIds.has(observation.gridId))
      throw new Error('invalid normalized input');
    if (
      observation.gridId === null ||
      observation.rowIndex === undefined ||
      observation.columnIndex === undefined
    ) {
      unresolvedPlacement++;
      continue;
    }
    cells.push({
      ...observation,
      location: {
        ...observation.location,
        path: repositoryRelativePath(observation.location.path, 'invalid_input'),
      },
    });
  }

  cells.sort((a, b) => {
    const left = stableKey(a);
    const right = stableKey(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const diagnostics: AriaGridOverlapDiagnostic[] = [];
  let truncated = false;
  for (let i = 0; i < cells.length; i++) {
    const first = cells[i]!;
    for (let j = i + 1; j < cells.length; j++) {
      const second = cells[j]!;
      if (first.gridId !== second.gridId) continue;
      const coordinate = witnessCoordinate(first, second);
      if (!coordinate) continue;
      if (diagnostics.length >= maxDiagnostics) {
        truncated = true;
        break;
      }
      diagnostics.push({
        gridId: first.gridId!,
        first: { rule: first.rule, location: first.location },
        second: { rule: second.rule, location: second.location },
        coordinate,
        evidenceLevel: 'static_tool',
      });
    }
    if (truncated) break;
  }
  return { validatorVersion: '1.0.0', diagnostics, incomplete: truncated, unresolvedPlacement };
}
