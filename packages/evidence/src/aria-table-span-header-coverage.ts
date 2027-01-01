/** Caller-normalized table data for comparing explicit column-header coverage. */
export const ARIA_TABLE_SPAN_HEADER_COVERAGE_VERSION = '1.0.0';
const LIMIT = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

type CellKind = 'data' | 'column_header' | 'row_header';
export interface AriaTableHeaderAssociations {
  readonly status: 'available';
  readonly headerIds: readonly string[];
}
export interface AriaTableCell {
  readonly cellId: string;
  readonly kind: CellKind;
  readonly rowIndex: number;
  readonly columnIndex: number;
  readonly rowSpan?: number;
  readonly columnSpan?: number;
  readonly headerAssociations: AriaTableHeaderAssociations | { readonly status: 'unavailable' };
}
export interface AriaTableSnapshot {
  readonly tableId: string;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly cells: readonly AriaTableCell[];
}
export interface AriaColumnInterval {
  readonly start: number;
  readonly end: number;
}
export interface AriaTableCoverageLoss {
  readonly tableId: string;
  readonly cellId: string;
  readonly intervals: readonly AriaColumnInterval[];
}
export interface AriaTableSpanHeaderCoverageResult {
  readonly losses: readonly AriaTableCoverageLoss[];
  readonly inconclusive: number;
  readonly evidenceCeiling: 'static_tool';
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER.test(value);
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validateSnapshot(input: unknown): Map<string, Map<string, AriaTableCell>> {
  if (!Array.isArray(input) || input.length > LIMIT) invalid();
  const snapshots = input as unknown[];
  const tables = new Map<string, Map<string, AriaTableCell>>();
  let totalCells = 0;
  let totalAssociations = 0;
  for (let i = 0; i < snapshots.length; i++) {
    if (!Object.hasOwn(snapshots, i)) invalid();
    const table = snapshots[i] as AriaTableSnapshot;
    if (
      !table ||
      !validId(table.tableId) ||
      !(table.rowCount === -1 || positive(table.rowCount)) ||
      !(table.columnCount === -1 || positive(table.columnCount)) ||
      !Array.isArray(table.cells) ||
      table.cells.length > LIMIT ||
      tables.has(table.tableId)
    )
      invalid();
    totalCells += table.cells.length;
    if (totalCells > LIMIT) invalid();
    const cells = new Map<string, AriaTableCell>();
    for (let j = 0; j < table.cells.length; j++) {
      if (!Object.hasOwn(table.cells, j)) invalid();
      const cellValue = table.cells[j];
      if (!cellValue) invalid();
      const cell = cellValue as AriaTableCell;
      if (
        !validId(cell.cellId) ||
        cells.has(cell.cellId) ||
        !['data', 'column_header', 'row_header'].includes(cell.kind) ||
        !positive(cell.rowIndex) ||
        !positive(cell.columnIndex) ||
        (cell.rowSpan !== undefined && !positive(cell.rowSpan)) ||
        (cell.columnSpan !== undefined && !positive(cell.columnSpan)) ||
        !cell.headerAssociations
      )
        invalid();
      const rowSpan = cell.rowSpan ?? 1;
      const columnSpan = cell.columnSpan ?? 1;
      if (rowSpan - 1 > Number.MAX_SAFE_INTEGER - cell.rowIndex + 1) invalid();
      if (
        table.rowCount !== -1 &&
        (cell.rowIndex > table.rowCount || rowSpan - 1 > table.rowCount - cell.rowIndex)
      )
        invalid();
      if (columnSpan - 1 > Number.MAX_SAFE_INTEGER - cell.columnIndex + 1) invalid();
      if (
        table.columnCount !== -1 &&
        (cell.columnIndex > table.columnCount ||
          columnSpan - 1 > table.columnCount - cell.columnIndex)
      )
        invalid();
      if (cell.headerAssociations.status === 'available') {
        const ids = cell.headerAssociations.headerIds;
        if (!Array.isArray(ids) || ids.length > LIMIT || new Set(ids).size !== ids.length)
          invalid();
        totalAssociations += ids.length;
        if (totalAssociations > LIMIT) invalid();
        for (let k = 0; k < ids.length; k++)
          if (!Object.hasOwn(ids, k) || !validId(ids[k])) invalid();
      } else if (cell.headerAssociations.status !== 'unavailable') invalid();
      cells.set(cell.cellId, cell);
    }
    for (const cell of cells.values()) {
      if (cell.headerAssociations.status !== 'available') continue;
      for (const id of cell.headerAssociations.headerIds) {
        const header = cells.get(id);
        if (!header || (header.kind !== 'column_header' && header.kind !== 'row_header')) invalid();
      }
    }
    tables.set(table.tableId, cells);
  }
  return tables;
}

function coverage(
  cell: AriaTableCell,
  cells: ReadonlyMap<string, AriaTableCell>,
): AriaColumnInterval[] {
  if (cell.headerAssociations.status !== 'available') return [];
  const ranges = cell.headerAssociations.headerIds
    .map((id) => cells.get(id)!)
    .filter((header) => header.kind === 'column_header')
    .map((header) => ({
      start: header.columnIndex,
      end: header.columnIndex + (header.columnSpan ?? 1) - 1,
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: AriaColumnInterval[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end + 1)
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    else merged.push(range);
  }
  return merged;
}

function subtract(
  before: readonly AriaColumnInterval[],
  after: readonly AriaColumnInterval[],
): AriaColumnInterval[] {
  const result: AriaColumnInterval[] = [];
  for (const source of before) {
    let cursor = source.start;
    for (const retained of after) {
      if (retained.end < cursor) continue;
      if (retained.start > source.end) break;
      if (retained.start > cursor)
        result.push({ start: cursor, end: Math.min(source.end, retained.start - 1) });
      cursor = Math.max(cursor, retained.end + 1);
      if (cursor > source.end) break;
    }
    if (cursor <= source.end) result.push({ start: cursor, end: source.end });
  }
  return result;
}

/** Compare explicit caller supplied associations; this does not derive browser header semantics. */
export function compareAriaTableSpanHeaderCoverage(
  beforeInput: readonly AriaTableSnapshot[],
  afterInput: readonly AriaTableSnapshot[],
): AriaTableSpanHeaderCoverageResult {
  const before = validateSnapshot(beforeInput);
  const after = validateSnapshot(afterInput);
  const losses: AriaTableCoverageLoss[] = [];
  let inconclusive = 0;
  for (const [tableId, oldCells] of before) {
    const newCells = after.get(tableId);
    if (!newCells) continue;
    for (const [cellId, oldCell] of oldCells) {
      if (oldCell.kind !== 'data') continue;
      const newCell = newCells.get(cellId);
      if (!newCell || newCell.kind !== 'data') continue;
      const oldTableCount = beforeInput.find((table) => table.tableId === tableId)!.columnCount;
      const newTableCount = afterInput.find((table) => table.tableId === tableId)!.columnCount;
      if (
        oldTableCount === -1 ||
        newTableCount === -1 ||
        oldCell.headerAssociations.status === 'unavailable' ||
        newCell.headerAssociations.status === 'unavailable'
      ) {
        inconclusive++;
        continue;
      }
      const intervals = subtract(coverage(oldCell, oldCells), coverage(newCell, newCells));
      if (intervals.length) losses.push({ tableId, cellId, intervals });
    }
  }
  losses.sort((a, b) => compare(a.tableId, b.tableId) || compare(a.cellId, b.cellId));
  return { losses, inconclusive, evidenceCeiling: 'static_tool' };
}
