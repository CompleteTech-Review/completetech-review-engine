/** Offline comparison of caller-normalized Markdown table widths. */
export const MARKDOWN_TABLE_COLUMN_FIT_VERSION = '1.0.0';

const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

interface MarkdownTableRow {
  readonly line: number;
  /** One entry per source cell, including empty cells, before renderer padding or truncation. */
  readonly cells: readonly string[];
}

export interface MarkdownTableColumnFitSnapshot {
  readonly complete: boolean;
  readonly tables: readonly {
    readonly documentPath: string;
    readonly tableId: string;
    readonly header: MarkdownTableRow;
    readonly rows: readonly (MarkdownTableRow & { readonly rowId: string })[];
  }[];
}

interface RowLocation {
  readonly line: number;
  readonly width: number;
}

interface IndexedTable {
  readonly documentPath: string;
  readonly tableId: string;
  readonly header: RowLocation;
  readonly rows: Map<string, RowLocation>;
}

interface RowMismatch {
  readonly rowId: string;
  readonly code: 'missing-cells' | 'extra-cells';
  readonly count: number;
  readonly before: RowLocation;
  readonly after: RowLocation;
}

interface Finding {
  readonly documentPath: string;
  readonly tableId: string;
  readonly header: { readonly before: RowLocation; readonly after: RowLocation };
  readonly changedWidth: 'header' | 'row' | 'both';
  readonly rows: readonly RowMismatch[];
  readonly evidenceLevel: 'static_tool';
}

interface Unresolved {
  readonly reason: 'incomplete-inventory';
  readonly side: 'before' | 'after' | 'both';
  readonly evidenceLevel: 'static_tool';
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isText(value: unknown, limit: number, allowEmpty = false): value is string {
  if (typeof value !== 'string' || (!allowEmpty && !value.length) || value.length > limit)
    return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function isPath(value: unknown): value is string {
  return (
    isText(value, PATH_LIMIT) &&
    !value.includes('\\') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function indexSnapshot(snapshot: MarkdownTableColumnFitSnapshot): Map<string, IndexedTable> {
  if (
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.tables) ||
    snapshot.tables.length > LIMIT
  )
    return invalid();

  const tables = new Map<string, IndexedTable>();
  const locations = new Set<string>();
  let cellCount = 0;

  function locate(documentPath: string, row: MarkdownTableRow): RowLocation {
    if (
      !row ||
      !Number.isSafeInteger(row.line) ||
      row.line < 1 ||
      !Array.isArray(row.cells) ||
      row.cells.length === 0
    )
      return invalid();
    const key = JSON.stringify([documentPath, row.line]);
    if (locations.has(key)) return invalid();
    locations.add(key);
    cellCount += row.cells.length;
    if (cellCount > LIMIT) return invalid();
    for (const cell of row.cells) {
      if (!isText(cell, TEXT_LIMIT, true)) return invalid();
    }
    return { line: row.line, width: row.cells.length };
  }

  for (const table of snapshot.tables) {
    if (
      !table ||
      !isPath(table.documentPath) ||
      !isText(table.tableId, ID_LIMIT) ||
      !Array.isArray(table.rows) ||
      table.rows.length > LIMIT
    )
      return invalid();
    const { documentPath, tableId } = table;
    const key = JSON.stringify([documentPath, tableId]);
    if (tables.has(key)) return invalid();
    const header = locate(documentPath, table.header);
    const rows = new Map<string, RowLocation>();
    for (const row of table.rows) {
      const location = locate(documentPath, row);
      if (location.line <= header.line || !isText(row.rowId, ID_LIMIT) || rows.has(row.rowId))
        return invalid();
      rows.set(row.rowId, location);
    }
    tables.set(key, { documentPath, tableId, header, rows });
  }
  return tables;
}

function compareTable(prior: IndexedTable, current: IndexedTable): Finding[] {
  const header = { before: prior.header, after: current.header };
  const common = {
    documentPath: current.documentPath,
    tableId: current.tableId,
    header,
    evidenceLevel: 'static_tool' as const,
  };
  const headerRows: RowMismatch[] = [];
  const findings: Finding[] = [];
  for (const rowId of [...current.rows.keys()].sort()) {
    const before = prior.rows.get(rowId);
    if (!before || before.width !== header.before.width) continue;
    const after = current.rows.get(rowId)!;
    const delta = after.width - header.after.width;
    if (delta === 0) continue;
    const mismatch: RowMismatch = {
      rowId,
      code: delta < 0 ? 'missing-cells' : 'extra-cells',
      count: Math.abs(delta),
      before,
      after,
    };
    // An unchanged row width can lose fit only through the shared header.
    if (before.width === after.width) {
      headerRows.push(mismatch);
    } else {
      const changedWidth = header.before.width === header.after.width ? 'row' : 'both';
      findings.push({ ...common, changedWidth, rows: [mismatch] });
    }
  }
  if (headerRows.length) findings.unshift({ ...common, changedWidth: 'header', rows: headerRows });
  return findings;
}

/** The caller establishes parser provenance, authorization, completeness and stable IDs. */
export function compareMarkdownTableColumnFit(input: {
  readonly before: MarkdownTableColumnFitSnapshot;
  readonly after: MarkdownTableColumnFitSnapshot;
}): {
  readonly helperVersion: typeof MARKDOWN_TABLE_COLUMN_FIT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly findings: readonly Finding[];
  readonly unresolved: readonly Unresolved[];
} {
  if (!input) return invalid();
  const before = indexSnapshot(input.before);
  const after = indexSnapshot(input.after);
  const findings: Finding[] = [];
  const unresolved: Unresolved[] = [];
  if (!input.before.complete || !input.after.complete) {
    unresolved.push({
      reason: 'incomplete-inventory',
      side: input.before.complete ? 'after' : input.after.complete ? 'before' : 'both',
      evidenceLevel: 'static_tool',
    });
  } else {
    for (const key of [...after.keys()].sort()) {
      const prior = before.get(key);
      if (prior) findings.push(...compareTable(prior, after.get(key)!));
    }
  }
  return {
    helperVersion: MARKDOWN_TABLE_COLUMN_FIT_VERSION,
    evidenceLevel: 'static_tool',
    findings,
    unresolved,
  };
}
