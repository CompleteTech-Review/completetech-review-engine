import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import type { AriaLocation, AriaRuleMapping } from './aria-rule-evidence.js';

export const ARIA_TABLE_HEADER_TARGETS_VERSION = '1.0.0';
const MAX_DOCUMENTS = 200;
const MAX_TABLES = 2000;
const MAX_CELLS = 20000;
const MAX_TOKENS = 1000;

export interface NormalizedTableCell {
  readonly id?: string;
  readonly kind: 'header' | 'data';
  readonly location: AriaLocation;
  /** The normalized whitespace-separated value of the explicit headers attribute. */
  readonly headers?: string;
}
export interface NormalizedTable {
  readonly id: string;
  readonly cells: readonly NormalizedTableCell[];
}
export interface NormalizedTableDocument {
  readonly path: string;
  readonly coverage: 'complete' | 'partial';
  readonly tables: readonly NormalizedTable[];
}
export interface AriaTableHeaderInventory {
  readonly documents: readonly NormalizedTableDocument[];
}

type HeaderReference =
  | { readonly code: 'missing-target'; readonly source: AriaLocation; readonly token: string }
  | {
      readonly code: 'data-cell-target';
      readonly source: AriaLocation;
      readonly target: AriaLocation;
      readonly token: string;
    }
  | {
      readonly code: 'cross-table-target';
      readonly source: AriaLocation;
      readonly target: AriaLocation;
      readonly token: string;
    }
  | {
      readonly code: 'ambiguous-duplicate-id';
      readonly source: AriaLocation;
      readonly token: string;
      readonly targets: readonly AriaLocation[];
    }
  | { readonly code: 'incomplete-coverage'; readonly source: AriaLocation; readonly token: string };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function dense(value: readonly unknown[]): boolean {
  for (let index = 0; index < value.length; index++) if (!Object.hasOwn(value, index)) return false;
  return true;
}
function validLocation(value: unknown): value is AriaLocation {
  if (!record(value)) return false;
  return (
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    value.path.length <= 512 &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0 &&
    (value.column === undefined ||
      (Number.isSafeInteger(value.column) && (value.column as number) > 0))
  );
}
function validate(inventory: AriaTableHeaderInventory): void {
  if (
    !inventory ||
    !Array.isArray(inventory.documents) ||
    inventory.documents.length > MAX_DOCUMENTS ||
    !dense(inventory.documents)
  )
    throw new Error('invalid normalized input');
  let tables = 0;
  let cells = 0;
  const paths = new Set<string>();
  for (const document of inventory.documents) {
    if (
      !document ||
      typeof document.path !== 'string' ||
      !document.path ||
      document.path.length > 512 ||
      !['complete', 'partial'].includes(document.coverage) ||
      !Array.isArray(document.tables) ||
      !dense(document.tables) ||
      paths.has(document.path)
    )
      throw new Error('invalid normalized input');
    paths.add(document.path);
    const tableIds = new Set<string>();
    for (const table of document.tables) {
      if (
        !table ||
        typeof table.id !== 'string' ||
        !table.id ||
        table.id.length > 128 ||
        tableIds.has(table.id) ||
        !Array.isArray(table.cells) ||
        !dense(table.cells)
      )
        throw new Error('invalid normalized input');
      tableIds.add(table.id);
      tables += 1;
      if (tables > MAX_TABLES) throw new Error('invalid normalized input');
      for (const cell of table.cells) {
        cells += 1;
        if (
          cells > MAX_CELLS ||
          !cell ||
          !['header', 'data'].includes(cell.kind) ||
          !validLocation(cell.location) ||
          cell.location.path !== document.path ||
          (cell.id !== undefined &&
            (typeof cell.id !== 'string' || !cell.id || cell.id.length > 512)) ||
          (cell.headers !== undefined &&
            (typeof cell.headers !== 'string' || cell.headers.length > 8192))
        )
          throw new Error('invalid normalized input');
        if (
          cell.headers !== undefined &&
          cell.headers.trim().split(/\s+/).filter(Boolean).length > MAX_TOKENS
        )
          throw new Error('invalid normalized input');
      }
    }
  }
}

/** Resolves explicit headers tokens against one normalized document; it does not infer scope or run a DOM. */
export function evaluateAriaTableHeaderTargets(
  inventory: AriaTableHeaderInventory,
  rule: string,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
): {
  readonly validatorVersion: typeof ARIA_TABLE_HEADER_TARGETS_VERSION;
  readonly mappingVersion: string;
  readonly status: 'complete' | 'incomplete';
  readonly diagnostics: readonly (HeaderReference & {
    readonly rule: string;
    readonly mapping: 'mapped' | 'unmapped';
    readonly findingType?: 'semantics' | 'aria';
    readonly wcag: readonly string[];
    readonly evidenceLevel: 'static_tool';
  })[];
} {
  validate(inventory);
  if (typeof rule !== 'string' || !/^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/.test(rule))
    throw new Error('invalid normalized input');
  const diagnostics: HeaderReference[] = [];
  const incomplete = inventory.documents.some((document) => document.coverage === 'partial');
  for (const document of inventory.documents) {
    const ids = new Map<string, { table: string; cell: NormalizedTableCell }[]>();
    for (const table of document.tables)
      for (const cell of table.cells) {
        if (cell.id !== undefined)
          ids.set(cell.id, [...(ids.get(cell.id) ?? []), { table: table.id, cell }]);
      }
    for (const table of document.tables)
      for (const cell of table.cells) {
        if (!cell.headers) continue;
        for (const token of [...new Set(cell.headers.trim().split(/\s+/).filter(Boolean))]) {
          const source = cell.location;
          const matches = ids.get(token) ?? [];
          if (matches.length > 1) {
            diagnostics.push({
              code: 'ambiguous-duplicate-id',
              source,
              token,
              targets: matches.map((m) => m.cell.location),
            });
          } else if (matches.length === 0) {
            if (document.coverage === 'partial') {
              diagnostics.push({ code: 'incomplete-coverage', source, token });
            } else diagnostics.push({ code: 'missing-target', source, token });
          } else {
            const match = matches[0]!;
            if (match.cell.kind !== 'header')
              diagnostics.push({
                code: 'data-cell-target',
                source,
                target: match.cell.location,
                token,
              });
            else if (match.table !== table.id)
              diagnostics.push({
                code: 'cross-table-target',
                source,
                target: match.cell.location,
                token,
              });
          }
        }
      }
  }
  diagnostics.sort(
    (left, right) =>
      compareText(left.source.path, right.source.path) ||
      left.source.line - right.source.line ||
      compareText(left.token, right.token) ||
      compareText(left.code, right.code),
  );
  const mapped = mapAriaRuleEvidence(
    {
      status: 'executed',
      tool: 'aria-table-header-targets',
      toolVersion: ARIA_TABLE_HEADER_TARGETS_VERSION,
    },
    mappings,
    diagnostics.map((item) => ({ rule, location: item.source })),
  );
  return {
    validatorVersion: ARIA_TABLE_HEADER_TARGETS_VERSION,
    mappingVersion: mapped.mappingVersion,
    status: incomplete ? 'incomplete' : 'complete',
    diagnostics: diagnostics.map((item, index) => ({ ...item, ...mapped.diagnostics[index]! })),
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
