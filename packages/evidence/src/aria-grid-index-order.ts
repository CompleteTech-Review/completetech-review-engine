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

export const ARIA_GRID_INDEX_ORDER_VERSION = '1.0.0';
const MAX_OBSERVATIONS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

/** A caller-normalized cell with explicit grid/row ownership and source sequence. */
export interface AriaGridIndexObservation extends AriaObservation {
  readonly gridId: string | null;
  readonly rowId: string | null;
  /** Positive order in the caller's declared source reading sequence. */
  readonly sourceOrder: number;
  readonly rowIndex?: number;
  readonly columnIndex?: number;
  readonly rowSpan?: number;
  readonly columnSpan?: number;
  readonly dynamic: boolean;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}
function positive(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}
function optionalPositive(value: unknown): value is number | undefined {
  return value === undefined || positive(value);
}
function range(index: number, span: number | undefined): readonly [number, number] {
  const end = index + (span ?? 1) - 1;
  if (!Number.isSafeInteger(end)) throw new Error('invalid normalized input');
  return [index, end];
}
function backwards(left: readonly [number, number], right: readonly [number, number]): boolean {
  return right[1] < left[0];
}
function fingerprint(item: AriaGridIndexObservation): string {
  return JSON.stringify([
    item.gridId,
    item.rowId,
    item.sourceOrder,
    item.rowIndex ?? null,
    item.columnIndex ?? null,
    item.rowSpan ?? null,
    item.columnSpan ?? null,
    item.dynamic,
    item.rule,
    item.location.path,
    item.location.line,
    item.location.column ?? null,
  ]);
}

/** Checks backwards explicit row/column indices in caller-declared source order. */
export function evaluateAriaGridIndexOrder(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  observations: readonly AriaGridIndexObservation[],
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: typeof ARIA_GRID_INDEX_ORDER_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly uncertain: number;
  readonly unchanged: number;
} {
  if (
    !Array.isArray(observations) ||
    observations.length > MAX_OBSERVATIONS ||
    !Array.isArray(changedFiles)
  )
    throw new Error('invalid normalized input');

  mapAriaRuleEvidence(provenance, mappings, observations);
  const unique = new Map<string, AriaGridIndexObservation>();
  const locations = new Map<string, string>();
  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid normalized input');
    const item = observations[i];
    if (
      !item ||
      !(item.gridId === null || identifier(item.gridId)) ||
      !(item.rowId === null || identifier(item.rowId)) ||
      !positive(item.sourceOrder) ||
      !optionalPositive(item.rowIndex) ||
      !optionalPositive(item.columnIndex) ||
      !optionalPositive(item.rowSpan) ||
      !optionalPositive(item.columnSpan) ||
      typeof item.dynamic !== 'boolean'
    )
      throw new Error('invalid normalized input');
    const path = repositoryRelativePath(item.location.path, 'invalid_input');
    const normalized = { ...item, location: { ...item.location, path } };
    const where = JSON.stringify([path, item.location.line, item.location.column ?? null]);
    const key = fingerprint(normalized);
    const previous = locations.get(where);
    if (previous !== undefined && previous !== key) throw new Error('invalid normalized input');
    locations.set(where, key);
    unique.set(key, normalized);
  }

  const items = [...unique.values()];
  let uncertain = 0;
  for (const item of items)
    if (
      item.gridId === null ||
      item.rowId === null ||
      item.dynamic ||
      item.rowIndex === undefined ||
      item.columnIndex === undefined
    )
      uncertain++;

  const implicated = new Set<AriaGridIndexObservation>();
  const grids = new Map<string, AriaGridIndexObservation[]>();
  for (const item of items) {
    if (item.gridId === null || item.rowId === null || item.dynamic) continue;
    const group = grids.get(item.gridId) ?? [];
    group.push(item);
    grids.set(item.gridId, group);
  }

  for (const cells of grids.values()) {
    const rowRecords = new Map<
      string,
      {
        order: number;
        index: readonly [number, number];
        cells: AriaGridIndexObservation[];
        ambiguous: boolean;
      }
    >();
    for (const item of cells) {
      if (item.rowIndex === undefined) continue;
      const index = range(item.rowIndex, item.rowSpan);
      const current = rowRecords.get(item.rowId!);
      if (current) {
        if (current.index[0] !== index[0] || current.index[1] !== index[1]) {
          current.ambiguous = true;
          uncertain++;
        }
        current.order = Math.min(current.order, item.sourceOrder);
        current.cells.push(item);
      } else
        rowRecords.set(item.rowId!, {
          order: item.sourceOrder,
          index,
          cells: [item],
          ambiguous: false,
        });
    }
    const rows = [...rowRecords.values()]
      .filter((row) => !row.ambiguous)
      .sort((a, b) => a.order - b.order);
    for (let i = 1; i < rows.length; i++) {
      const previous = rows[i - 1]!;
      const current = rows[i]!;
      if (previous.order === current.order) {
        uncertain++;
        continue;
      }
      if (backwards(previous.index, current.index)) {
        previous.cells.forEach((item) => implicated.add(item));
        current.cells.forEach((item) => implicated.add(item));
      }
    }

    const byRow = new Map<string, AriaGridIndexObservation[]>();
    for (const item of cells) {
      if (item.columnIndex === undefined) continue;
      const group = byRow.get(item.rowId!) ?? [];
      group.push(item);
      byRow.set(item.rowId!, group);
    }
    for (const rowCells of byRow.values()) {
      rowCells.sort((a, b) => a.sourceOrder - b.sourceOrder);
      for (let i = 1; i < rowCells.length; i++) {
        const previous = rowCells[i - 1]!;
        const current = rowCells[i]!;
        if (previous.sourceOrder === current.sourceOrder) {
          uncertain++;
          continue;
        }
        if (
          backwards(
            range(previous.columnIndex!, previous.columnSpan),
            range(current.columnIndex!, current.columnSpan),
          )
        ) {
          implicated.add(previous);
          implicated.add(current);
        }
      }
    }
  }

  const changed = indexChangedLines(changedFiles);
  const findings: AriaObservation[] = [];
  let unchanged = 0;
  for (const item of implicated) {
    if (matchChange(changed, item.location.path, item.location.line) === 'changed_line')
      findings.push(item);
    else unchanged++;
  }
  findings.sort(
    (a, b) =>
      a.location.path.localeCompare(b.location.path) ||
      a.location.line - b.location.line ||
      (a.location.column ?? 0) - (b.location.column ?? 0) ||
      a.rule.localeCompare(b.rule),
  );
  const mapped = mapAriaRuleEvidence(provenance, mappings, findings);
  return { ...mapped, validatorVersion: ARIA_GRID_INDEX_ORDER_VERSION, uncertain, unchanged };
}
