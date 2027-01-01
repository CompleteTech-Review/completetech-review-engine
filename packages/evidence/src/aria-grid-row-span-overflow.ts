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

/** Offline comparator for retained ARIA grid cells that newly overflow after a span edit. */
export const ARIA_GRID_ROW_SPAN_OVERFLOW_VERSION = '1.0.0';

const MAX_ITEMS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

export type AriaGridSpanAxis = 'row' | 'column';

/** Cell coordinate and span observation with a caller-supplied cell identity within its grid. */
export interface AriaGridSpanCellObservation extends AriaGridCellObservation {
  readonly cellId: string;
}

/** Normalized snapshot of declared ARIA grids and their cell observations. */
export interface AriaGridSpanSnapshot {
  readonly grids: readonly AriaGridDimensions[];
  readonly observations: readonly AriaGridSpanCellObservation[];
}

/** Span-edit overflow finding attributed to a retained cell with unchanged origin and grid size. */
export interface AriaGridSpanOverflowFinding extends AriaRuleDiagnostic {
  readonly kind: 'span_edit_overflow';
  readonly gridId: string;
  readonly cellId: string;
  readonly axis: AriaGridSpanAxis;
  readonly originIndex: number;
  readonly previousSpan: number;
  readonly currentSpan: number;
  readonly declaredExtent: number;
  readonly lastOccupiedIndex: number;
}

export interface AriaGridRowSpanOverflowResult {
  readonly validatorVersion: typeof ARIA_GRID_ROW_SPAN_OVERFLOW_VERSION;
  readonly coordinateRangesValidatorVersion: string;
  readonly mappingVersion: string;
  readonly evidenceCeiling: 'static_tool';
  readonly findings: readonly AriaGridSpanOverflowFinding[];
  readonly genericDiagnostics: readonly AriaRuleDiagnostic[];
  readonly suppressedGenericCount: number;
  readonly inconclusive: number;
  readonly unchanged: number;
}

interface NormalizedSnapshot {
  readonly grids: readonly AriaGridDimensions[];
  readonly observations: readonly AriaGridSpanCellObservation[];
  readonly gridById: ReadonlyMap<string, AriaGridDimensions>;
  readonly cellByIdentity: ReadonlyMap<string, AriaGridSpanCellObservation>;
}

interface PendingOverflow {
  readonly observationIndex: number;
  readonly gridId: string;
  readonly cellId: string;
  readonly axis: AriaGridSpanAxis;
  readonly originIndex: number;
  readonly previousSpan: number;
  readonly currentSpan: number;
  readonly declaredExtent: number;
  readonly lastOccupiedIndex: number;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function validTotal(value: unknown): value is number {
  return value === -1 || positiveInt(value);
}

function validOptionalCoordinate(value: unknown): value is number | undefined {
  return value === undefined || positiveInt(value);
}

function cellIdentityKey(gridId: string, cellId: string): string {
  return JSON.stringify([gridId, cellId]);
}

function exceeds(index: number | undefined, span: number | undefined, dimension: number): boolean {
  if (index === undefined || index > dimension) return index !== undefined;
  const resolvedSpan = span ?? 1;
  // Subtraction avoids overflowing when the index and span are safe integers.
  return resolvedSpan - 1 > dimension - index;
}

function safeLastOccupiedIndex(index: number, span: number): number {
  if (span - 1 > Number.MAX_SAFE_INTEGER - index) invalid();
  return index + (span - 1);
}

function snapshotLocation(raw: unknown): AriaLocation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const loc = raw as AriaLocation;
  const rawPath = loc.path;
  const line = loc.line;
  const column = loc.column;
  const endLine = loc.endLine;
  const endColumn = loc.endColumn;
  if (typeof rawPath !== 'string' || rawPath.length > 512) invalid();
  let path: string;
  try {
    path = repositoryRelativePath(rawPath, 'invalid_input');
  } catch {
    invalid();
  }
  return {
    path,
    line,
    ...(column === undefined ? {} : { column }),
    ...(endLine === undefined ? {} : { endLine }),
    ...(endColumn === undefined ? {} : { endColumn }),
  };
}

function snapshotProvenance(raw: AriaExecutionProvenance): AriaExecutionProvenance {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const status = raw.status;
  const tool = raw.tool;
  const toolVersion = raw.toolVersion;
  return { status, tool, toolVersion };
}

function snapshotMappings(raw: {
  readonly version: string;
  readonly rules: readonly AriaRuleMapping[];
}): { readonly version: string; readonly rules: readonly AriaRuleMapping[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const version = raw.version;
  const rawRules = raw.rules;
  if (!Array.isArray(rawRules) || rawRules.length > MAX_ITEMS) invalid();
  const rules: AriaRuleMapping[] = [];
  for (let i = 0; i < rawRules.length; i++) {
    if (!Object.hasOwn(rawRules, i)) invalid();
    const entry = rawRules[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) invalid();
    const rawWcag = entry.wcag;
    if (!Array.isArray(rawWcag) || rawWcag.length > 10) invalid();
    const wcag: string[] = [];
    for (let j = 0; j < rawWcag.length; j++) {
      if (!Object.hasOwn(rawWcag, j)) invalid();
      wcag.push(rawWcag[j] as string);
    }
    rules.push({
      tool: entry.tool,
      toolVersion: entry.toolVersion,
      rule: entry.rule,
      findingType: entry.findingType,
      wcag,
    });
  }
  return { version, rules };
}

function normalizeSnapshot(raw: AriaGridSpanSnapshot): NormalizedSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const rawGrids = raw.grids;
  const rawObservations = raw.observations;
  if (
    !Array.isArray(rawGrids) ||
    rawGrids.length > MAX_ITEMS ||
    !Array.isArray(rawObservations) ||
    rawObservations.length > MAX_ITEMS
  )
    invalid();

  const grids: AriaGridDimensions[] = [];
  const gridById = new Map<string, AriaGridDimensions>();
  for (let i = 0; i < rawGrids.length; i++) {
    if (!Object.hasOwn(rawGrids, i)) invalid();
    const entry = rawGrids[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) invalid();
    const id = entry.id;
    const rowCount = entry.rowCount;
    const columnCount = entry.columnCount;
    if (!validIdentifier(id) || !validTotal(rowCount) || !validTotal(columnCount)) invalid();
    if (gridById.has(id)) invalid();
    const grid: AriaGridDimensions = { id, rowCount, columnCount };
    grids.push(grid);
    gridById.set(id, grid);
  }

  const observations: AriaGridSpanCellObservation[] = [];
  const cellByIdentity = new Map<string, AriaGridSpanCellObservation>();
  for (let i = 0; i < rawObservations.length; i++) {
    if (!Object.hasOwn(rawObservations, i)) invalid();
    const entry = rawObservations[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) invalid();
    const cellId = entry.cellId;
    const gridId = entry.gridId;
    const rule = entry.rule;
    const rowIndex = entry.rowIndex;
    const columnIndex = entry.columnIndex;
    const rowSpan = entry.rowSpan;
    const columnSpan = entry.columnSpan;

    if (
      !validIdentifier(cellId) ||
      !(gridId === null || validIdentifier(gridId)) ||
      !validOptionalCoordinate(rowIndex) ||
      !validOptionalCoordinate(columnIndex) ||
      !validOptionalCoordinate(rowSpan) ||
      !validOptionalCoordinate(columnSpan)
    )
      invalid();

    // Ensure any resolved inclusive end is an exact safe integer.
    if (rowIndex !== undefined) safeLastOccupiedIndex(rowIndex, rowSpan ?? 1);
    if (columnIndex !== undefined) safeLastOccupiedIndex(columnIndex, columnSpan ?? 1);

    const location = snapshotLocation(entry.location);
    const observation: AriaGridSpanCellObservation = {
      cellId,
      gridId,
      rule,
      location,
      ...(rowIndex === undefined ? {} : { rowIndex }),
      ...(columnIndex === undefined ? {} : { columnIndex }),
      ...(rowSpan === undefined ? {} : { rowSpan }),
      ...(columnSpan === undefined ? {} : { columnSpan }),
    };

    if (gridId !== null) {
      if (!gridById.has(gridId)) invalid();
      const identity = cellIdentityKey(gridId, cellId);
      if (cellByIdentity.has(identity)) invalid();
      cellByIdentity.set(identity, observation);
    }

    observations.push(observation);
  }

  return { grids, observations, gridById, cellByIdentity };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function axisOrder(axis: AriaGridSpanAxis): number {
  return axis === 'row' ? 0 : 1;
}

function compareFindings(
  left: AriaGridSpanOverflowFinding,
  right: AriaGridSpanOverflowFinding,
): number {
  return (
    compareText(left.location.path, right.location.path) ||
    left.location.line - right.location.line ||
    (left.location.column ?? 0) - (right.location.column ?? 0) ||
    compareText(left.gridId, right.gridId) ||
    compareText(left.cellId, right.cellId) ||
    axisOrder(left.axis) - axisOrder(right.axis) ||
    compareText(left.rule, right.rule)
  );
}

/**
 * Compares two caller-normalized ARIA grid snapshots for retained cells that newly span
 * beyond a declared row or column total after a span edit with unchanged origin and grid
 * dimensions. Builds on `evaluateAriaGridCoordinateRanges`, reuses `mapAriaRuleEvidence`
 * for rule mapping, and suppresses duplicate generic coordinate findings for attributed cells.
 * Does not inspect a DOM, execute a checker, or infer keyboard or screen reader behavior.
 */
export function evaluateAriaGridRowSpanOverflow(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  before: AriaGridSpanSnapshot,
  after: AriaGridSpanSnapshot,
  changedFiles: readonly ChangedFile[],
): AriaGridRowSpanOverflowResult {
  const safeProvenance = snapshotProvenance(provenance);
  const safeMappings = snapshotMappings(mappings);
  const beforeSnapshot = normalizeSnapshot(before);
  const afterSnapshot = normalizeSnapshot(after);

  // Snapshot and validate changed lines once so accessor-backed inputs cannot drift.
  const changed = indexChangedLines(changedFiles);
  const safeChangedFiles: ChangedFile[] = [...changed.entries()].map(([path, lines]) => ({
    path,
    lines,
  }));

  // Validate both snapshots and the head-side changed-line index using the existing range rules.
  evaluateAriaGridCoordinateRanges(
    safeProvenance,
    safeMappings,
    beforeSnapshot.grids,
    beforeSnapshot.observations,
    [],
  );
  const afterCoordinateResult = evaluateAriaGridCoordinateRanges(
    safeProvenance,
    safeMappings,
    afterSnapshot.grids,
    afterSnapshot.observations,
    safeChangedFiles,
  );

  const pending: PendingOverflow[] = [];
  const attributedObservationIndices = new Set<number>();

  for (let i = 0; i < afterSnapshot.observations.length; i++) {
    const afterCell = afterSnapshot.observations[i]!;
    if (afterCell.gridId === null) continue;
    if (matchChange(changed, afterCell.location.path, afterCell.location.line) !== 'changed_line')
      continue;

    const afterGrid = afterSnapshot.gridById.get(afterCell.gridId);
    const beforeGrid = beforeSnapshot.gridById.get(afterCell.gridId);
    if (!afterGrid || !beforeGrid) continue;
    if (
      beforeGrid.rowCount !== afterGrid.rowCount ||
      beforeGrid.columnCount !== afterGrid.columnCount
    )
      continue;

    const beforeCell = beforeSnapshot.cellByIdentity.get(
      cellIdentityKey(afterCell.gridId, afterCell.cellId),
    );
    if (!beforeCell) continue;
    if (
      beforeCell.rowIndex !== afterCell.rowIndex ||
      beforeCell.columnIndex !== afterCell.columnIndex
    )
      continue;

    const beforeRowSpan = beforeCell.rowSpan ?? 1;
    const afterRowSpan = afterCell.rowSpan ?? 1;
    const beforeColumnSpan = beforeCell.columnSpan ?? 1;
    const afterColumnSpan = afterCell.columnSpan ?? 1;

    const rowNewlyOverflows =
      afterGrid.rowCount !== -1 &&
      afterCell.rowIndex !== undefined &&
      afterRowSpan !== beforeRowSpan &&
      !exceeds(beforeCell.rowIndex, beforeRowSpan, beforeGrid.rowCount) &&
      exceeds(afterCell.rowIndex, afterRowSpan, afterGrid.rowCount);

    const columnNewlyOverflows =
      afterGrid.columnCount !== -1 &&
      afterCell.columnIndex !== undefined &&
      afterColumnSpan !== beforeColumnSpan &&
      !exceeds(beforeCell.columnIndex, beforeColumnSpan, beforeGrid.columnCount) &&
      exceeds(afterCell.columnIndex, afterColumnSpan, afterGrid.columnCount);

    if (rowNewlyOverflows) {
      attributedObservationIndices.add(i);
      pending.push({
        observationIndex: i,
        gridId: afterCell.gridId,
        cellId: afterCell.cellId,
        axis: 'row',
        originIndex: afterCell.rowIndex!,
        previousSpan: beforeRowSpan,
        currentSpan: afterRowSpan,
        declaredExtent: afterGrid.rowCount,
        lastOccupiedIndex: safeLastOccupiedIndex(afterCell.rowIndex!, afterRowSpan),
      });
    }

    if (columnNewlyOverflows) {
      attributedObservationIndices.add(i);
      pending.push({
        observationIndex: i,
        gridId: afterCell.gridId,
        cellId: afterCell.cellId,
        axis: 'column',
        originIndex: afterCell.columnIndex!,
        previousSpan: beforeColumnSpan,
        currentSpan: afterColumnSpan,
        declaredExtent: afterGrid.columnCount,
        lastOccupiedIndex: safeLastOccupiedIndex(afterCell.columnIndex!, afterColumnSpan),
      });
    }
  }

  // Map each attributed cell observation at most once to stay within ARIA_RULE_EVIDENCE_MAX_ITEMS.
  const attributedOrder = [...attributedObservationIndices];
  const mappedAttributed = mapAriaRuleEvidence(
    safeProvenance,
    safeMappings,
    attributedOrder.map((index): AriaObservation => {
      const obs = afterSnapshot.observations[index]!;
      return { rule: obs.rule, location: obs.location };
    }),
  );
  const diagnosticByObsIndex = new Map<number, AriaRuleDiagnostic>();
  for (let i = 0; i < attributedOrder.length; i++) {
    diagnosticByObsIndex.set(attributedOrder[i]!, mappedAttributed.diagnostics[i]!);
  }

  const findings: AriaGridSpanOverflowFinding[] = pending
    .map((item) => {
      const diagnostic = diagnosticByObsIndex.get(item.observationIndex)!;
      return {
        ...diagnostic,
        location: { ...diagnostic.location },
        wcag: [...diagnostic.wcag],
        evidence: { ...diagnostic.evidence },
        kind: 'span_edit_overflow' as const,
        gridId: item.gridId,
        cellId: item.cellId,
        axis: item.axis,
        originIndex: item.originIndex,
        previousSpan: item.previousSpan,
        currentSpan: item.currentSpan,
        declaredExtent: item.declaredExtent,
        lastOccupiedIndex: item.lastOccupiedIndex,
      };
    })
    .sort(compareFindings);

  const nonAttributedObservations = afterSnapshot.observations.filter(
    (_, index) => !attributedObservationIndices.has(index),
  );
  const genericResult =
    attributedObservationIndices.size === 0
      ? afterCoordinateResult
      : evaluateAriaGridCoordinateRanges(
          safeProvenance,
          safeMappings,
          afterSnapshot.grids,
          nonAttributedObservations,
          safeChangedFiles,
        );

  return {
    validatorVersion: ARIA_GRID_ROW_SPAN_OVERFLOW_VERSION,
    coordinateRangesValidatorVersion: afterCoordinateResult.validatorVersion,
    mappingVersion: afterCoordinateResult.mappingVersion,
    evidenceCeiling: 'static_tool',
    findings,
    genericDiagnostics: genericResult.diagnostics,
    suppressedGenericCount:
      afterCoordinateResult.diagnostics.length - genericResult.diagnostics.length,
    inconclusive: afterCoordinateResult.inconclusive,
    unchanged: afterCoordinateResult.unchanged,
  };
}
