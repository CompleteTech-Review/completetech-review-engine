/**
 * Offline detection of Gherkin Scenario Outline edits where distinct Examples
 * rows exercising different inputs keep distinct expected values but newly
 * collapse to the same complete rendered `Then` assertion sequence.
 *
 * Internal helper: not re-exported from `@ctr/evidence`. Performs no Gherkin
 * parsing or execution, infers no intended outcomes, emits no cell or step
 * values, and caps all evidence at `model_inferred`.
 */
export const GHERKIN_OUTLINE_ASSERTION_FANOUT_VERSION = '1.0.0';

/** Maximum Scenario Outlines allowed per revision. */
export const MAX_OUTLINES = 1000;
/** Maximum total Examples blocks allowed per revision. */
export const MAX_EXAMPLES_BLOCKS = 2000;
/** Maximum columns allowed in an Examples block or column classification list. */
export const MAX_COLUMNS = 128;
/** Maximum total Examples rows allowed per revision. */
export const MAX_ROWS = 10000;
/** Maximum normalized `Then` steps allowed per outline. */
export const MAX_THEN_STEPS = 256;
/** Maximum segments allowed per normalized `Then` step. */
export const MAX_SEGMENTS_PER_STEP = 256;
/** Maximum total `(matched row × Then step)` renders across both revisions. */
export const MAX_TOTAL_RENDERED_STEPS = 20000;
/** Maximum UTF-16 length of a single rendered `Then` step. */
export const MAX_SINGLE_STEP_CHARS = 8192;
/** Maximum cumulative UTF-16 length across all rendered `Then` steps. */
export const MAX_TOTAL_RENDERED_CHARS = 250000;
/** Maximum fanout groups emitted in the output. */
export const MAX_OUTPUT_GROUPS = 5000;
/** Maximum combined affected and unresolved rows emitted in the output. */
export const MAX_OUTPUT_ROWS = 10000;
/** Maximum UTF-16 length of identity strings and column names. */
export const MAX_ID_CHARS = 256;
/** Maximum UTF-16 length of literal segment text or raw cell values. */
export const MAX_TEXT_CHARS = 4096;

export interface GherkinAssertionLiteralSegment {
  readonly kind: 'literal';
  readonly text: string;
}

export interface GherkinAssertionPlaceholderSegment {
  readonly kind: 'placeholder';
  readonly column: string;
}

export type GherkinAssertionSegment =
  GherkinAssertionLiteralSegment | GherkinAssertionPlaceholderSegment;

export interface GherkinNormalizedThenStep {
  readonly id: string;
  readonly line?: number;
  readonly segments: readonly GherkinAssertionSegment[];
}

export interface GherkinAssertionExampleRow {
  /** Explicit caller-supplied row identity stable across row reordering. */
  readonly rowId: string;
  readonly line?: number;
  readonly cells: readonly string[];
}

export interface GherkinAssertionExamplesBlock {
  /** Explicit caller-supplied Examples block identity. */
  readonly examplesId: string;
  readonly name?: string;
  readonly line?: number;
  readonly headers: readonly string[];
  readonly rows: readonly GherkinAssertionExampleRow[];
}

export interface GherkinAssertionOutline {
  /** Explicit caller-supplied feature identity. */
  readonly featureId: string;
  readonly featurePath: string;
  /** Explicit caller-supplied scenario identity. */
  readonly scenarioId: string;
  readonly scenarioName: string;
  /** Caller-aligned input column names; must be disjoint from `expectationColumns`. */
  readonly inputColumns: readonly string[];
  /** Caller-aligned expectation column names; must be disjoint from `inputColumns`. */
  readonly expectationColumns: readonly string[];
  /** Normalized `Then` steps in assertion order. */
  readonly thenSteps: readonly GherkinNormalizedThenStep[];
  /** Examples blocks belonging to this Scenario Outline. */
  readonly examples: readonly GherkinAssertionExamplesBlock[];
}

export interface GherkinAssertionFanoutInput {
  readonly before: readonly GherkinAssertionOutline[];
  readonly after: readonly GherkinAssertionOutline[];
}

export interface GherkinAssertionFanoutRowRef {
  readonly rowId: string;
  readonly beforeExamplesId: string;
  readonly beforeExamplesName?: string;
  readonly beforeLine?: number;
  readonly afterExamplesId: string;
  readonly afterExamplesName?: string;
  readonly afterLine?: number;
}

export interface GherkinAssertionFanoutGroup {
  readonly featureId: string;
  readonly featurePath: string;
  readonly scenarioId: string;
  readonly scenarioName: string;
  readonly beforeDistinctAssertionCount: number;
  readonly distinctInputCount: number;
  readonly distinctExpectedCount: number;
  readonly affectedRowCount: number;
  readonly rows: readonly GherkinAssertionFanoutRowRef[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinAssertionFanoutUnresolvedRow {
  readonly stage: 'before' | 'after';
  readonly featureId: string;
  readonly featurePath: string;
  readonly scenarioId: string;
  readonly examplesId: string;
  readonly examplesName?: string;
  readonly rowId: string;
  readonly line?: number;
  readonly reason: 'unresolved_placeholder';
  readonly unresolvedColumns: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinAssertionFanoutSummary {
  readonly matchedScenarioCount: number;
  readonly matchedRowCount: number;
  readonly affectedGroupCount: number;
  readonly affectedRowCount: number;
  readonly unresolvedRowCount: number;
}

export interface GherkinAssertionFanoutResult {
  readonly version: typeof GHERKIN_OUTLINE_ASSERTION_FANOUT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly representsTestExecution: false;
  readonly summary: GherkinAssertionFanoutSummary;
  readonly groups: readonly GherkinAssertionFanoutGroup[];
  readonly unresolvedRows: readonly GherkinAssertionFanoutUnresolvedRow[];
}

const INVALID_INPUT = 'Invalid gherkin outline assertion fanout input';
const OUTPUT_LIMIT = 'Gherkin outline assertion fanout output exceeds limit';

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const isNonEmptyText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

const isBoundedText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

const isOptionalPositiveInt = (value: unknown): value is number | undefined =>
  value === undefined || (Number.isSafeInteger(value) && (value as number) >= 1);

const scenarioKey = (featureId: string, scenarioId: string) =>
  JSON.stringify([featureId, scenarioId]);

interface IndexedRow {
  readonly rowId: string;
  readonly examplesId: string;
  readonly examplesName?: string;
  readonly line?: number;
  readonly cellsByHeader: ReadonlyMap<string, string>;
  readonly headerSet: ReadonlySet<string>;
}

interface IndexedOutline {
  readonly outline: GherkinAssertionOutline;
  readonly inputColumns: readonly string[];
  readonly expectationColumns: readonly string[];
  readonly rowsById: Map<string, IndexedRow>;
}

function validateColumnList(raw: unknown, label: 'input' | 'expectation'): string[] {
  void label;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_COLUMNS) {
    throw new Error(INVALID_INPUT);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const col of raw) {
    if (!isNonEmptyText(col, MAX_ID_CHARS) || seen.has(col)) {
      throw new Error(INVALID_INPUT);
    }
    seen.add(col);
    result.push(col);
  }
  result.sort(compare);
  return result;
}

function validateThenSteps(rawSteps: unknown): void {
  if (!Array.isArray(rawSteps) || rawSteps.length > MAX_THEN_STEPS) {
    throw new Error(INVALID_INPUT);
  }
  const stepIds = new Set<string>();
  for (const step of rawSteps) {
    if (!step || typeof step !== 'object') {
      throw new Error(INVALID_INPUT);
    }
    const candidate = step as GherkinNormalizedThenStep;
    if (!isNonEmptyText(candidate.id, MAX_ID_CHARS) || stepIds.has(candidate.id)) {
      throw new Error(INVALID_INPUT);
    }
    if (!isOptionalPositiveInt(candidate.line)) {
      throw new Error(INVALID_INPUT);
    }
    stepIds.add(candidate.id);

    if (
      !Array.isArray(candidate.segments) ||
      candidate.segments.length === 0 ||
      candidate.segments.length > MAX_SEGMENTS_PER_STEP
    ) {
      throw new Error(INVALID_INPUT);
    }
    for (const seg of candidate.segments) {
      if (!seg || typeof seg !== 'object') {
        throw new Error(INVALID_INPUT);
      }
      if (seg.kind === 'literal') {
        if (!isBoundedText(seg.text, MAX_TEXT_CHARS)) {
          throw new Error(INVALID_INPUT);
        }
      } else if (seg.kind === 'placeholder') {
        if (!isNonEmptyText(seg.column, MAX_ID_CHARS)) {
          throw new Error(INVALID_INPUT);
        }
      } else {
        throw new Error(INVALID_INPUT);
      }
    }
  }
}

function indexRevision(rawOutlines: unknown): Map<string, IndexedOutline> {
  if (!Array.isArray(rawOutlines) || rawOutlines.length > MAX_OUTLINES) {
    throw new Error(INVALID_INPUT);
  }

  const index = new Map<string, IndexedOutline>();
  let totalBlocks = 0;
  let totalRows = 0;

  for (const rawOutline of rawOutlines) {
    if (!rawOutline || typeof rawOutline !== 'object') {
      throw new Error(INVALID_INPUT);
    }
    const outline = rawOutline as GherkinAssertionOutline;
    if (
      !isNonEmptyText(outline.featureId, MAX_ID_CHARS) ||
      !isNonEmptyText(outline.featurePath, MAX_ID_CHARS) ||
      !isNonEmptyText(outline.scenarioId, MAX_ID_CHARS) ||
      !isNonEmptyText(outline.scenarioName, MAX_ID_CHARS)
    ) {
      throw new Error(INVALID_INPUT);
    }

    const key = scenarioKey(outline.featureId, outline.scenarioId);
    if (index.has(key)) {
      throw new Error(INVALID_INPUT);
    }

    const inputColumns = validateColumnList(outline.inputColumns, 'input');
    const expectationColumns = validateColumnList(outline.expectationColumns, 'expectation');
    const inputSet = new Set(inputColumns);
    for (const expCol of expectationColumns) {
      if (inputSet.has(expCol)) {
        throw new Error(INVALID_INPUT);
      }
    }

    validateThenSteps(outline.thenSteps);

    if (!Array.isArray(outline.examples)) {
      throw new Error(INVALID_INPUT);
    }
    totalBlocks += outline.examples.length;
    if (totalBlocks > MAX_EXAMPLES_BLOCKS) {
      throw new Error(INVALID_INPUT);
    }

    const blockIds = new Set<string>();
    const rowsById = new Map<string, IndexedRow>();

    for (const rawBlock of outline.examples) {
      if (!rawBlock || typeof rawBlock !== 'object') {
        throw new Error(INVALID_INPUT);
      }
      const block = rawBlock as GherkinAssertionExamplesBlock;
      if (
        !isNonEmptyText(block.examplesId, MAX_ID_CHARS) ||
        blockIds.has(block.examplesId) ||
        !isOptionalPositiveInt(block.line)
      ) {
        throw new Error(INVALID_INPUT);
      }
      if (block.name !== undefined && !isNonEmptyText(block.name, MAX_ID_CHARS)) {
        throw new Error(INVALID_INPUT);
      }
      blockIds.add(block.examplesId);

      if (!Array.isArray(block.headers) || block.headers.length > MAX_COLUMNS) {
        throw new Error(INVALID_INPUT);
      }
      const headerSet = new Set<string>();
      for (const header of block.headers) {
        if (!isNonEmptyText(header, MAX_ID_CHARS) || headerSet.has(header)) {
          throw new Error(INVALID_INPUT);
        }
        headerSet.add(header);
      }

      for (const col of inputColumns) {
        if (!headerSet.has(col)) {
          throw new Error(INVALID_INPUT);
        }
      }
      for (const col of expectationColumns) {
        if (!headerSet.has(col)) {
          throw new Error(INVALID_INPUT);
        }
      }

      if (!Array.isArray(block.rows)) {
        throw new Error(INVALID_INPUT);
      }
      totalRows += block.rows.length;
      if (totalRows > MAX_ROWS) {
        throw new Error(INVALID_INPUT);
      }

      for (const rawRow of block.rows) {
        if (!rawRow || typeof rawRow !== 'object') {
          throw new Error(INVALID_INPUT);
        }
        const row = rawRow as GherkinAssertionExampleRow;
        if (
          !isNonEmptyText(row.rowId, MAX_ID_CHARS) ||
          rowsById.has(row.rowId) ||
          !isOptionalPositiveInt(row.line)
        ) {
          throw new Error(INVALID_INPUT);
        }
        if (!Array.isArray(row.cells) || row.cells.length !== block.headers.length) {
          throw new Error(INVALID_INPUT);
        }

        const cellsByHeader = new Map<string, string>();
        for (let i = 0; i < block.headers.length; i += 1) {
          const cell = row.cells[i];
          if (!isBoundedText(cell, MAX_TEXT_CHARS)) {
            throw new Error(INVALID_INPUT);
          }
          cellsByHeader.set(block.headers[i]!, cell);
        }

        rowsById.set(row.rowId, {
          rowId: row.rowId,
          examplesId: block.examplesId,
          ...(block.name !== undefined ? { examplesName: block.name } : {}),
          ...(row.line !== undefined ? { line: row.line } : {}),
          cellsByHeader,
          headerSet,
        });
      }
    }

    index.set(key, {
      outline,
      inputColumns,
      expectationColumns,
      rowsById,
    });
  }

  return index;
}

function columnTupleKey(columns: readonly string[], cellsByHeader: ReadonlyMap<string, string>) {
  const tuple = columns.map((col) => [col, cellsByHeader.get(col)!]);
  return JSON.stringify(tuple);
}

interface RenderBudget {
  renderedSteps: number;
  renderedChars: number;
}

type RenderOutcome =
  | { readonly ok: true; readonly sequenceKey: string }
  | { readonly ok: false; readonly unresolvedColumns: readonly string[] };

function renderAssertionSequence(
  steps: readonly GherkinNormalizedThenStep[],
  row: IndexedRow,
  budget: RenderBudget,
): RenderOutcome {
  const unresolved = new Set<string>();
  const renderedSteps: string[] = [];

  for (const step of steps) {
    budget.renderedSteps += 1;
    if (budget.renderedSteps > MAX_TOTAL_RENDERED_STEPS) {
      throw new Error(INVALID_INPUT);
    }

    let stepLength = 0;
    const parts: string[] = [];
    let stepMissing = false;

    for (const seg of step.segments) {
      if (seg.kind === 'literal') {
        stepLength += seg.text.length;
        parts.push(seg.text);
      } else {
        const value = row.cellsByHeader.get(seg.column);
        if (value === undefined) {
          unresolved.add(seg.column);
          stepMissing = true;
          continue;
        }
        stepLength += value.length;
        parts.push(value);
      }
    }

    if (stepMissing) {
      continue;
    }

    if (
      stepLength > MAX_SINGLE_STEP_CHARS ||
      budget.renderedChars + stepLength > MAX_TOTAL_RENDERED_CHARS
    ) {
      throw new Error(INVALID_INPUT);
    }
    budget.renderedChars += stepLength;
    renderedSteps.push(parts.join(''));
  }

  if (unresolved.size > 0) {
    return {
      ok: false,
      unresolvedColumns: [...unresolved].sort(compare),
    };
  }

  return {
    ok: true,
    sequenceKey: JSON.stringify(renderedSteps),
  };
}

function sameColumns(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface MatchedRowEntry {
  readonly rowId: string;
  readonly beforeRow: IndexedRow;
  readonly afterRow: IndexedRow;
  readonly beforeSequenceKey: string;
  readonly afterSequenceKey: string;
  readonly beforeInputKey: string;
  readonly afterInputKey: string;
  readonly beforeExpectedKey: string;
  readonly afterExpectedKey: string;
}

function compareRowRef(a: GherkinAssertionFanoutRowRef, b: GherkinAssertionFanoutRowRef): number {
  return (
    compare(a.afterExamplesId, b.afterExamplesId) ||
    compare(a.beforeExamplesId, b.beforeExamplesId) ||
    compare(a.rowId, b.rowId)
  );
}

/**
 * Measures whether distinct `Examples` rows exercising different inputs retain
 * distinct expected values while newly coinciding on the exact same complete
 * rendered `Then` assertion sequence after an outline edit.
 *
 * Rows are grouped in O(n) by their complete rendered `after` assertion
 * sequence rather than compared pairwise.
 */
export function analyzeGherkinOutlineAssertionFanout(
  input: GherkinAssertionFanoutInput,
): GherkinAssertionFanoutResult {
  if (!input || typeof input !== 'object') {
    throw new Error(INVALID_INPUT);
  }

  const beforeIndex = indexRevision(input.before);
  const afterIndex = indexRevision(input.after);
  const budget: RenderBudget = { renderedSteps: 0, renderedChars: 0 };

  const groups: GherkinAssertionFanoutGroup[] = [];
  const unresolvedRows: GherkinAssertionFanoutUnresolvedRow[] = [];

  let matchedScenarioCount = 0;
  let matchedRowCount = 0;
  let affectedRowCount = 0;

  const matchedKeys = [...beforeIndex.keys()].filter((key) => afterIndex.has(key)).sort(compare);

  for (const key of matchedKeys) {
    const beforeEntry = beforeIndex.get(key)!;
    const afterEntry = afterIndex.get(key)!;

    if (
      !sameColumns(beforeEntry.inputColumns, afterEntry.inputColumns) ||
      !sameColumns(beforeEntry.expectationColumns, afterEntry.expectationColumns)
    ) {
      throw new Error(INVALID_INPUT);
    }

    matchedScenarioCount += 1;

    const buckets = new Map<string, MatchedRowEntry[]>();
    const rowIds = [...beforeEntry.rowsById.keys()]
      .filter((id) => afterEntry.rowsById.has(id))
      .sort(compare);

    for (const rowId of rowIds) {
      const beforeRow = beforeEntry.rowsById.get(rowId)!;
      const afterRow = afterEntry.rowsById.get(rowId)!;
      matchedRowCount += 1;

      const beforeRendered = renderAssertionSequence(
        beforeEntry.outline.thenSteps,
        beforeRow,
        budget,
      );
      const afterRendered = renderAssertionSequence(afterEntry.outline.thenSteps, afterRow, budget);

      if (!beforeRendered.ok) {
        unresolvedRows.push({
          stage: 'before',
          featureId: beforeEntry.outline.featureId,
          featurePath: beforeEntry.outline.featurePath,
          scenarioId: beforeEntry.outline.scenarioId,
          examplesId: beforeRow.examplesId,
          ...(beforeRow.examplesName !== undefined ? { examplesName: beforeRow.examplesName } : {}),
          rowId,
          ...(beforeRow.line !== undefined ? { line: beforeRow.line } : {}),
          reason: 'unresolved_placeholder',
          unresolvedColumns: beforeRendered.unresolvedColumns,
          evidenceLevel: 'model_inferred',
        });
      }

      if (!afterRendered.ok) {
        unresolvedRows.push({
          stage: 'after',
          featureId: afterEntry.outline.featureId,
          featurePath: afterEntry.outline.featurePath,
          scenarioId: afterEntry.outline.scenarioId,
          examplesId: afterRow.examplesId,
          ...(afterRow.examplesName !== undefined ? { examplesName: afterRow.examplesName } : {}),
          rowId,
          ...(afterRow.line !== undefined ? { line: afterRow.line } : {}),
          reason: 'unresolved_placeholder',
          unresolvedColumns: afterRendered.unresolvedColumns,
          evidenceLevel: 'model_inferred',
        });
      }

      if (!beforeRendered.ok || !afterRendered.ok) {
        continue;
      }

      const entry: MatchedRowEntry = {
        rowId,
        beforeRow,
        afterRow,
        beforeSequenceKey: beforeRendered.sequenceKey,
        afterSequenceKey: afterRendered.sequenceKey,
        beforeInputKey: columnTupleKey(beforeEntry.inputColumns, beforeRow.cellsByHeader),
        afterInputKey: columnTupleKey(afterEntry.inputColumns, afterRow.cellsByHeader),
        beforeExpectedKey: columnTupleKey(beforeEntry.expectationColumns, beforeRow.cellsByHeader),
        afterExpectedKey: columnTupleKey(afterEntry.expectationColumns, afterRow.cellsByHeader),
      };

      let bucket = buckets.get(entry.afterSequenceKey);
      if (!bucket) {
        bucket = [];
        buckets.set(entry.afterSequenceKey, bucket);
      }
      bucket.push(entry);
    }

    for (const bucket of buckets.values()) {
      if (bucket.length < 2) {
        continue;
      }

      const beforeSeqs = new Set<string>();
      const beforeInputs = new Set<string>();
      const afterInputs = new Set<string>();
      const beforeExpected = new Set<string>();
      const afterExpected = new Set<string>();

      for (const entry of bucket) {
        beforeSeqs.add(entry.beforeSequenceKey);
        beforeInputs.add(entry.beforeInputKey);
        afterInputs.add(entry.afterInputKey);
        beforeExpected.add(entry.beforeExpectedKey);
        afterExpected.add(entry.afterExpectedKey);
      }

      // Report only groups that:
      // 1. exercise distinct inputs (both before and after),
      // 2. keep distinct expected values (both before and after), and
      // 3. newly coincide on the same complete after assertion sequence.
      if (
        beforeSeqs.size < 2 ||
        beforeInputs.size < 2 ||
        afterInputs.size < 2 ||
        beforeExpected.size < 2 ||
        afterExpected.size < 2
      ) {
        continue;
      }

      const rows: GherkinAssertionFanoutRowRef[] = bucket
        .map((entry) => ({
          rowId: entry.rowId,
          beforeExamplesId: entry.beforeRow.examplesId,
          ...(entry.beforeRow.examplesName !== undefined
            ? { beforeExamplesName: entry.beforeRow.examplesName }
            : {}),
          ...(entry.beforeRow.line !== undefined ? { beforeLine: entry.beforeRow.line } : {}),
          afterExamplesId: entry.afterRow.examplesId,
          ...(entry.afterRow.examplesName !== undefined
            ? { afterExamplesName: entry.afterRow.examplesName }
            : {}),
          ...(entry.afterRow.line !== undefined ? { afterLine: entry.afterRow.line } : {}),
        }))
        .sort(compareRowRef);

      affectedRowCount += rows.length;
      if (affectedRowCount + unresolvedRows.length > MAX_OUTPUT_ROWS) {
        throw new Error(OUTPUT_LIMIT);
      }

      groups.push({
        featureId: afterEntry.outline.featureId,
        featurePath: afterEntry.outline.featurePath,
        scenarioId: afterEntry.outline.scenarioId,
        scenarioName: afterEntry.outline.scenarioName,
        beforeDistinctAssertionCount: beforeSeqs.size,
        distinctInputCount: afterInputs.size,
        distinctExpectedCount: afterExpected.size,
        affectedRowCount: rows.length,
        rows,
        evidenceLevel: 'model_inferred',
      });

      if (groups.length > MAX_OUTPUT_GROUPS) {
        throw new Error(OUTPUT_LIMIT);
      }
    }
  }

  if (affectedRowCount + unresolvedRows.length > MAX_OUTPUT_ROWS) {
    throw new Error(OUTPUT_LIMIT);
  }

  groups.sort(
    (a, b) =>
      compare(a.featureId, b.featureId) ||
      compare(a.featurePath, b.featurePath) ||
      compare(a.scenarioId, b.scenarioId) ||
      compare(a.rows[0]?.afterExamplesId ?? '', b.rows[0]?.afterExamplesId ?? '') ||
      compare(a.rows[0]?.rowId ?? '', b.rows[0]?.rowId ?? ''),
  );

  unresolvedRows.sort(
    (a, b) =>
      compare(a.featureId, b.featureId) ||
      compare(a.featurePath, b.featurePath) ||
      compare(a.scenarioId, b.scenarioId) ||
      compare(a.stage, b.stage) ||
      compare(a.examplesId, b.examplesId) ||
      compare(a.rowId, b.rowId),
  );

  return {
    version: GHERKIN_OUTLINE_ASSERTION_FANOUT_VERSION,
    evidenceLevel: 'model_inferred',
    representsTestExecution: false,
    summary: {
      matchedScenarioCount,
      matchedRowCount,
      affectedGroupCount: groups.length,
      affectedRowCount,
      unresolvedRowCount: unresolvedRows.length,
    },
    groups,
    unresolvedRows,
  };
}
