import { repositoryRelativePath } from './changed-lines.js';

/** Bounded offline comparator for resolved header-axis alignment in normalized simple tables. */
export const ARIA_TABLE_HEADER_AXIS_VERSION = '1.0.0';
export const ARIA_TABLE_HEADER_AXIS_MAX_TABLES = 200;
export const ARIA_TABLE_HEADER_AXIS_MAX_CELLS = 20_000;
export const ARIA_TABLE_HEADER_AXIS_MAX_LINKS = 20_000;
export const ARIA_TABLE_HEADER_AXIS_MAX_CHARS = 1_000_000;

export type AriaTableHeaderScope = 'col' | 'row' | 'colgroup' | 'rowgroup';

export interface AriaTableHeaderAxisLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface AriaTableCell {
  readonly id: string;
  readonly kind: 'header' | 'data';
  readonly location: AriaTableHeaderAxisLocation;
  readonly row: number;
  readonly column: number;
  readonly rowSpan: number;
  readonly columnSpan: number;
  readonly scope?: AriaTableHeaderScope;
  readonly headers: readonly string[];
}

export interface AriaTable {
  readonly id: string;
  readonly location: AriaTableHeaderAxisLocation;
  readonly complete: boolean;
  readonly cells: readonly AriaTableCell[];
}

export interface AriaTableHeaderAxisInput {
  readonly tables: readonly AriaTable[];
}

export interface AriaTableAxisRange {
  readonly start: number;
  readonly span: number;
}

export interface AriaTableHeaderAxisDiagnostic {
  readonly rule: 'aria/table-header-axis';
  readonly tableId: string;
  readonly cellId: string;
  readonly headerId: string;
  readonly scope: 'col' | 'row';
  readonly axis: 'column' | 'row';
  readonly cellLocation: AriaTableHeaderAxisLocation;
  readonly headerLocation: AriaTableHeaderAxisLocation;
  readonly cellRange: AriaTableAxisRange;
  readonly headerRange: AriaTableAxisRange;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface AriaTableHeaderAxisComparison {
  readonly validatorVersion: typeof ARIA_TABLE_HEADER_AXIS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
  readonly diagnostics: readonly AriaTableHeaderAxisDiagnostic[];
  readonly unchangedInconsistent: number;
  readonly unresolvedLinks: number;
  readonly unsupportedScopes: number;
  readonly unknownScopes: number;
  readonly incompleteTables: number;
}

interface SnapshotResult {
  readonly inconsistent: Map<string, AriaTableHeaderAxisDiagnostic>;
  readonly unresolvedLinks: number;
  readonly unsupportedScopes: number;
  readonly unknownScopes: number;
  readonly incompleteTables: number;
}

const INVALID = 'invalid normalized input';
const VALID_KINDS = new Set<AriaTableCell['kind']>(['header', 'data']);
const VALID_SCOPES = new Set<AriaTableHeaderScope>(['col', 'row', 'colgroup', 'rowgroup']);

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isValidLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !hasControlCharacter(value)
  );
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function normalizeLocation(value: unknown): AriaTableHeaderAxisLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(INVALID);
  const candidate = value as AriaTableHeaderAxisLocation;
  if (
    typeof candidate.path !== 'string' ||
    candidate.path.length > 512 ||
    !isPositiveInteger(candidate.line) ||
    (candidate.column !== undefined && !isPositiveInteger(candidate.column))
  ) {
    throw new Error(INVALID);
  }
  let path: string;
  try {
    path = repositoryRelativePath(candidate.path, 'invalid_input');
  } catch {
    throw new Error(INVALID);
  }
  return {
    path,
    line: candidate.line,
    ...(candidate.column === undefined ? {} : { column: candidate.column }),
  };
}

function rangesOverlap(aStart: number, aSpan: number, bStart: number, bSpan: number): boolean {
  // Subtraction avoids integer overflow when start and span are near Number.MAX_SAFE_INTEGER.
  if (aStart <= bStart) return bStart - aStart <= aSpan - 1;
  return aStart - bStart <= bSpan - 1;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareDiagnostics(
  left: AriaTableHeaderAxisDiagnostic,
  right: AriaTableHeaderAxisDiagnostic,
): number {
  return (
    compareStrings(left.tableId, right.tableId) ||
    compareStrings(left.cellId, right.cellId) ||
    compareStrings(left.headerId, right.headerId)
  );
}

function linkKey(tableId: string, cellId: string, headerId: string): string {
  return JSON.stringify([tableId, cellId, headerId]);
}

function inspectSnapshot(input: AriaTableHeaderAxisInput): SnapshotResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.tables) ||
    input.tables.length > ARIA_TABLE_HEADER_AXIS_MAX_TABLES
  ) {
    throw new Error(INVALID);
  }

  let cellCount = 0;
  let linkCount = 0;
  let charCount = 0;
  const tableIds = new Set<string>();
  const inconsistent = new Map<string, AriaTableHeaderAxisDiagnostic>();
  let unresolvedLinks = 0;
  let unsupportedScopes = 0;
  let unknownScopes = 0;
  let incompleteTables = 0;

  for (let tableIndex = 0; tableIndex < input.tables.length; tableIndex++) {
    if (!Object.hasOwn(input.tables, tableIndex)) throw new Error(INVALID);
    const table = input.tables[tableIndex];
    if (
      !table ||
      typeof table !== 'object' ||
      Array.isArray(table) ||
      !isValidLabel(table.id) ||
      typeof table.complete !== 'boolean' ||
      !Array.isArray(table.cells) ||
      tableIds.has(table.id)
    ) {
      throw new Error(INVALID);
    }
    const tableLocation = normalizeLocation(table.location);
    tableIds.add(table.id);
    charCount += table.id.length + tableLocation.path.length;
    if (charCount > ARIA_TABLE_HEADER_AXIS_MAX_CHARS) throw new Error(INVALID);

    cellCount += table.cells.length;
    if (cellCount > ARIA_TABLE_HEADER_AXIS_MAX_CELLS) throw new Error(INVALID);

    const cellsById = new Map<string, AriaTableCell & { location: AriaTableHeaderAxisLocation }>();
    const orderedCells: Array<AriaTableCell & { location: AriaTableHeaderAxisLocation }> = [];

    for (let cellIndex = 0; cellIndex < table.cells.length; cellIndex++) {
      if (!Object.hasOwn(table.cells, cellIndex)) throw new Error(INVALID);
      const rawCell = table.cells[cellIndex];
      if (
        !rawCell ||
        typeof rawCell !== 'object' ||
        Array.isArray(rawCell) ||
        !isValidLabel(rawCell.id) ||
        !VALID_KINDS.has(rawCell.kind) ||
        !isPositiveInteger(rawCell.row) ||
        !isPositiveInteger(rawCell.column) ||
        !isPositiveInteger(rawCell.rowSpan) ||
        !isPositiveInteger(rawCell.columnSpan) ||
        (rawCell.scope !== undefined && !VALID_SCOPES.has(rawCell.scope)) ||
        !Array.isArray(rawCell.headers) ||
        cellsById.has(rawCell.id)
      ) {
        throw new Error(INVALID);
      }
      const cellLocation = normalizeLocation(rawCell.location);
      linkCount += rawCell.headers.length;
      if (linkCount > ARIA_TABLE_HEADER_AXIS_MAX_LINKS) throw new Error(INVALID);

      charCount += rawCell.id.length + cellLocation.path.length;
      const seenHeaders = new Set<string>();
      const uniqueHeaders: string[] = [];
      for (let headerIndex = 0; headerIndex < rawCell.headers.length; headerIndex++) {
        if (!Object.hasOwn(rawCell.headers, headerIndex)) throw new Error(INVALID);
        const headerId = rawCell.headers[headerIndex];
        if (!isValidLabel(headerId)) throw new Error(INVALID);
        charCount += headerId.length;
        if (!seenHeaders.has(headerId)) {
          seenHeaders.add(headerId);
          uniqueHeaders.push(headerId);
        }
      }
      if (charCount > ARIA_TABLE_HEADER_AXIS_MAX_CHARS) throw new Error(INVALID);

      const normalized: AriaTableCell & { location: AriaTableHeaderAxisLocation } = {
        ...rawCell,
        location: cellLocation,
        headers: uniqueHeaders,
      };
      cellsById.set(normalized.id, normalized);
      orderedCells.push(normalized);
    }

    if (!table.complete) {
      incompleteTables++;
      continue;
    }

    for (const cell of orderedCells) {
      for (const headerId of cell.headers) {
        if (headerId === cell.id) continue;
        const header = cellsById.get(headerId);
        // Keep general missing-target and non-header-target checks separate.
        if (!header || header.kind !== 'header') {
          unresolvedLinks++;
          continue;
        }
        if (header.scope === undefined) {
          unknownScopes++;
          continue;
        }
        if (header.scope === 'colgroup' || header.scope === 'rowgroup') {
          unsupportedScopes++;
          continue;
        }
        const axis = header.scope === 'col' ? 'column' : 'row';
        const headerRange: AriaTableAxisRange =
          axis === 'column'
            ? { start: header.column, span: header.columnSpan }
            : { start: header.row, span: header.rowSpan };
        const cellRange: AriaTableAxisRange =
          axis === 'column'
            ? { start: cell.column, span: cell.columnSpan }
            : { start: cell.row, span: cell.rowSpan };
        if (rangesOverlap(headerRange.start, headerRange.span, cellRange.start, cellRange.span)) {
          continue;
        }
        const key = linkKey(table.id, cell.id, header.id);
        inconsistent.set(key, {
          rule: 'aria/table-header-axis',
          tableId: table.id,
          cellId: cell.id,
          headerId: header.id,
          scope: header.scope,
          axis,
          cellLocation: cell.location,
          headerLocation: header.location,
          cellRange,
          headerRange,
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      }
    }
  }

  return {
    inconsistent,
    unresolvedLinks,
    unsupportedScopes,
    unknownScopes,
    incompleteTables,
  };
}

/**
 * Compares two caller-normalized simple-table snapshots and reports newly inconsistent
 * header-axis links. Performs no DOM parsing, sandbox execution, or live integration.
 */
export function compareAriaTableHeaderAxis(
  before: AriaTableHeaderAxisInput,
  after: AriaTableHeaderAxisInput,
): AriaTableHeaderAxisComparison {
  const beforeResult = inspectSnapshot(before);
  const afterResult = inspectSnapshot(after);

  const diagnostics: AriaTableHeaderAxisDiagnostic[] = [];
  let unchangedInconsistent = 0;

  for (const [key, diagnostic] of afterResult.inconsistent) {
    if (beforeResult.inconsistent.has(key)) {
      unchangedInconsistent++;
      continue;
    }
    diagnostics.push(diagnostic);
  }
  diagnostics.sort(compareDiagnostics);

  return {
    validatorVersion: ARIA_TABLE_HEADER_AXIS_VERSION,
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
    diagnostics,
    unchangedInconsistent,
    unresolvedLinks: afterResult.unresolvedLinks,
    unsupportedScopes: afterResult.unsupportedScopes,
    unknownScopes: afterResult.unknownScopes,
    incompleteTables: afterResult.incompleteTables,
  };
}
