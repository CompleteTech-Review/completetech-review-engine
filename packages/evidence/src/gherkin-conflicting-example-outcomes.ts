import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingBlock,
  type GherkinExampleBindingOutline,
  type GherkinExampleBindingRow,
} from './gherkin-example-bindings.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
  RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline detection of contradictory expectations among usable Scenario Outline rows. */
export const GHERKIN_CONFLICTING_EXAMPLE_OUTCOMES_VERSION = '1.0.0';

export interface GherkinConflictingExampleOutline extends GherkinExampleBindingOutline {
  /** Caller-classified input column names. Must be disjoint from `expectedColumns`. */
  readonly inputColumns: readonly string[];
  /** Caller-classified expected-output column names. Must be disjoint from `inputColumns`. */
  readonly expectedColumns: readonly string[];
}

export type GherkinOutcomeConflictDiagnosticCode = 'missing_classified_column' | 'unstable_headers';

export interface GherkinExampleRowLocation {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
}

export interface GherkinExampleOutcomeVariant {
  /** Distinct row locations sharing the same expected-output tuple (cell text omitted). */
  readonly rows: readonly GherkinExampleRowLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinConflictingExampleOutcome {
  readonly path: string;
  readonly outlineLine: number;
  readonly scenario: string;
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly inputColumns: readonly string[];
  readonly expectedColumns: readonly string[];
  readonly rowCount: number;
  readonly distinctExpectedCount: number;
  readonly variants: readonly GherkinExampleOutcomeVariant[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinOutcomeConflictDiagnostic {
  readonly code: GherkinOutcomeConflictDiagnosticCode;
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number | null;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly references: readonly RequirementTraceReference[];
  readonly columns?: readonly string[];
  readonly message: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinConflictingExampleCoverageTarget extends AuthorizedRequirementTraceTarget {
  readonly status: 'referenced' | 'uninstantiable' | 'unreferenced' | 'unknown' | 'ambiguous';
  readonly conflictCount: number;
  readonly scenarios: ReturnType<
    typeof analyzeGherkinExampleBindings
  >['coverage']['targets'][number]['scenarios'];
  readonly gaps: ReturnType<
    typeof analyzeGherkinExampleBindings
  >['coverage']['targets'][number]['gaps'];
  readonly candidates?: readonly AuthorizedRequirementTraceTarget[];
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin conflicting example outcomes input';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: { readonly kind: RequirementTraceTargetKind; readonly identifier: string }) =>
  JSON.stringify([ref.kind, ref.identifier]);
const outlineKey = (path: string, outlineLine: number, scenario: string) =>
  JSON.stringify([path, outlineLine, scenario]);
const blockKey = (
  path: string,
  outlineLine: number,
  examplesLine: number,
  scenario: string,
  examplesName?: string,
) => JSON.stringify([path, outlineLine, examplesLine, scenario, examplesName ?? '']);
const rowKey = (
  path: string,
  outlineLine: number,
  examplesLine: number,
  rowLine: number,
  scenario: string,
  examplesName?: string,
) => JSON.stringify([path, outlineLine, examplesLine, rowLine, scenario, examplesName ?? '']);

const DIAG_ORDER: Record<GherkinOutcomeConflictDiagnosticCode, number> = {
  missing_classified_column: 0,
  unstable_headers: 1,
};

function compareLocation(a: GherkinExampleRowLocation, b: GherkinExampleRowLocation): number {
  return (
    compare(a.path, b.path) ||
    a.outlineLine - b.outlineLine ||
    a.examplesLine - b.examplesLine ||
    a.rowLine - b.rowLine ||
    compare(a.scenario, b.scenario) ||
    compare(a.examplesName ?? '', b.examplesName ?? '')
  );
}

function validateColumnSet(columns: unknown, counter: { totalColumns: number }): string[] {
  if (!Array.isArray(columns) || columns.length === 0) throw new Error(INVALID_INPUT);
  counter.totalColumns += columns.length;
  if (counter.totalColumns > LIMIT) throw new Error(INVALID_INPUT);

  const unique = new Set<string>();
  for (const column of columns) {
    if (!text(column, 128) || unique.has(column)) throw new Error(INVALID_INPUT);
    unique.add(column);
  }
  return [...unique].sort(compare);
}

function headerSetSignature(headers: readonly string[]): string {
  return JSON.stringify([...new Set(headers)].sort(compare));
}

function buildHeaderIndex(headers: readonly string[]): Map<string, number> {
  const index = new Map<string, number>();
  for (let i = 0; i < headers.length; i += 1) {
    index.set(headers[i]!, i);
  }
  return index;
}

function projectTuple(
  cells: readonly string[],
  headerIndex: Map<string, number>,
  columns: readonly string[],
): string {
  const values = columns.map((column) => cells[headerIndex.get(column)!]!);
  return JSON.stringify(values);
}

/**
 * Detects contradictory expected-output tuples among usable rows in the same
 * Gherkin Scenario Outline and uniquely resolved requirement.
 *
 * Reuses `analyzeGherkinExampleBindings` for row eligibility and authorized
 * target resolution. Cell text is never exposed in returned diagnostics or
 * conflicts. All outputs remain capped at `model_inferred` and never imply
 * that any scenario executed or passed.
 */
export function analyzeGherkinConflictingExampleOutcomes(input: {
  readonly outlines: readonly GherkinConflictingExampleOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.outlines) ||
    !Array.isArray(input.authorizedTargets) ||
    input.outlines.length > LIMIT ||
    input.authorizedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    throw new Error(INVALID_INPUT);

  const columnCounter = { totalColumns: 0 };
  const outlineMeta = new Map<
    string,
    {
      readonly path: string;
      readonly line: number;
      readonly name: string;
      readonly inputColumns: readonly string[];
      readonly expectedColumns: readonly string[];
      readonly references: readonly RequirementTraceReference[];
    }
  >();
  const blockMeta = new Map<
    string,
    {
      readonly outlineKey: string;
      readonly block: GherkinExampleBindingBlock;
      readonly headerIndex: Map<string, number>;
      readonly headerSignature: string;
    }
  >();
  const rowCells = new Map<string, readonly string[]>();

  const projectedOutlines: GherkinExampleBindingOutline[] = [];

  for (const outline of input.outlines) {
    if (!outline || typeof outline !== 'object' || !Array.isArray(outline.examples))
      throw new Error(INVALID_INPUT);

    const inputColumns = validateColumnSet(outline.inputColumns, columnCounter);
    const expectedColumns = validateColumnSet(outline.expectedColumns, columnCounter);
    const inputSet = new Set(inputColumns);
    for (const expected of expectedColumns) {
      if (inputSet.has(expected)) throw new Error(INVALID_INPUT);
    }

    const projected: GherkinExampleBindingOutline = {
      path: outline.path,
      line: outline.line,
      name: outline.name,
      references: outline.references,
      steps: outline.steps,
      examples: outline.examples,
    };
    projectedOutlines.push(projected);

    const oKey = outlineKey(outline.path, outline.line, outline.name);
    if (outlineMeta.has(oKey)) throw new Error(INVALID_INPUT);
    outlineMeta.set(oKey, {
      path: outline.path,
      line: outline.line,
      name: outline.name,
      inputColumns,
      expectedColumns,
      references: outline.references,
    });

    for (const block of outline.examples) {
      if (
        !block ||
        typeof block !== 'object' ||
        !Array.isArray(block.headers) ||
        !Array.isArray(block.rows)
      )
        throw new Error(INVALID_INPUT);

      const examplesName = block.name ? block.name : undefined;
      const bKey = blockKey(outline.path, outline.line, block.line, outline.name, examplesName);
      if (blockMeta.has(bKey)) throw new Error(INVALID_INPUT);

      blockMeta.set(bKey, {
        outlineKey: oKey,
        block,
        headerIndex: buildHeaderIndex(block.headers),
        headerSignature: headerSetSignature(block.headers),
      });

      for (const row of block.rows as readonly GherkinExampleBindingRow[]) {
        if (!row || typeof row !== 'object' || !Array.isArray(row.cells))
          throw new Error(INVALID_INPUT);
        const rKey = rowKey(
          outline.path,
          outline.line,
          block.line,
          row.line,
          outline.name,
          examplesName,
        );
        if (rowCells.has(rKey)) throw new Error(INVALID_INPUT);
        rowCells.set(rKey, row.cells);
      }
    }
  }

  let bindings: ReturnType<typeof analyzeGherkinExampleBindings>;
  try {
    bindings = analyzeGherkinExampleBindings({
      outlines: projectedOutlines,
      authorizedTargets: input.authorizedTargets,
      inventoryComplete: input.inventoryComplete,
    });
  } catch {
    throw new Error(INVALID_INPUT);
  }

  const uniquelyResolvedRefs = new Set<string>();
  for (const target of bindings.coverage.targets) {
    if (target.status === 'referenced') {
      uniquelyResolvedRefs.add(refKey(target));
    }
  }

  // Group usable rows by outline and by block so malformed sibling blocks
  // (already excluded by analyzeGherkinExampleBindings) do not affect header stability.
  const usableByOutline = new Map<string, typeof bindings.usableRows>();
  const usableBlocksByOutline = new Map<string, Set<string>>();
  for (const row of bindings.usableRows) {
    const oKey = outlineKey(row.path, row.outlineLine, row.scenario);
    const bKey = blockKey(
      row.path,
      row.outlineLine,
      row.examplesLine,
      row.scenario,
      row.examplesName,
    );
    const list = usableByOutline.get(oKey) ?? [];
    list.push(row);
    usableByOutline.set(oKey, list);

    const blocks = usableBlocksByOutline.get(oKey) ?? new Set<string>();
    blocks.add(bKey);
    usableBlocksByOutline.set(oKey, blocks);
  }

  const diagnostics: GherkinOutcomeConflictDiagnostic[] = [];
  const unsupportedBlocks = new Set<string>();
  const unsupportedRefs = new Set<string>();
  const supportedRefs = new Set<string>();

  for (const [oKey, bKeys] of usableBlocksByOutline) {
    const meta = outlineMeta.get(oKey)!;
    const classified = [...meta.inputColumns, ...meta.expectedColumns].sort(compare);
    const signatures = new Set<string>();
    const outlineRefsMap = new Map<string, RequirementTraceReference>();
    for (const row of usableByOutline.get(oKey) ?? []) {
      for (const ref of row.references) outlineRefsMap.set(refKey(ref), ref);
    }
    const outlineRefs = [...outlineRefsMap].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);

    for (const bKey of bKeys) {
      const bInfo = blockMeta.get(bKey)!;
      signatures.add(bInfo.headerSignature);

      const missingColumns = classified.filter((column) => !bInfo.headerIndex.has(column));
      if (missingColumns.length > 0) {
        unsupportedBlocks.add(bKey);
        const examplesName = bInfo.block.name ? bInfo.block.name : undefined;
        const blockRefMap = new Map<string, RequirementTraceReference>();
        for (const row of usableByOutline.get(oKey) ?? []) {
          if (
            row.examplesLine === bInfo.block.line &&
            (row.examplesName ?? '') === (examplesName ?? '')
          ) {
            for (const ref of row.references) {
              const key = refKey(ref);
              blockRefMap.set(key, ref);
              unsupportedRefs.add(key);
            }
          }
        }
        const blockRefs = [...blockRefMap].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);

        diagnostics.push({
          code: 'missing_classified_column',
          path: meta.path,
          outlineLine: meta.line,
          examplesLine: bInfo.block.line,
          scenario: meta.name,
          ...(examplesName ? { examplesName } : {}),
          references: blockRefs,
          columns: missingColumns,
          message: `Examples block is missing classified column(s): ${missingColumns.join(', ')}.`,
          evidenceLevel: 'model_inferred',
        });
      }
    }

    if (signatures.size > 1) {
      for (const bKey of bKeys) unsupportedBlocks.add(bKey);
      for (const ref of outlineRefs) unsupportedRefs.add(refKey(ref));
      diagnostics.push({
        code: 'unstable_headers',
        path: meta.path,
        outlineLine: meta.line,
        examplesLine: null,
        scenario: meta.name,
        references: outlineRefs,
        message: 'Examples blocks in the same Scenario Outline have different header sets.',
        evidenceLevel: 'model_inferred',
      });
    }
  }

  let analyzedRowCount = 0;
  let expandedGroupsCount = 0;

  // outlineKey + refKey + inputTuple -> expectedTuple -> row locations
  const groups = new Map<
    string,
    {
      readonly path: string;
      readonly outlineLine: number;
      readonly scenario: string;
      readonly kind: RequirementTraceTargetKind;
      readonly identifier: string;
      readonly inputColumns: readonly string[];
      readonly expectedColumns: readonly string[];
      readonly expectedBuckets: Map<string, GherkinExampleRowLocation[]>;
    }
  >();

  for (const row of bindings.usableRows) {
    const oKey = outlineKey(row.path, row.outlineLine, row.scenario);
    const bKey = blockKey(
      row.path,
      row.outlineLine,
      row.examplesLine,
      row.scenario,
      row.examplesName,
    );
    if (unsupportedBlocks.has(bKey)) continue;

    const meta = outlineMeta.get(oKey)!;
    const bInfo = blockMeta.get(bKey)!;
    const cells = rowCells.get(
      rowKey(
        row.path,
        row.outlineLine,
        row.examplesLine,
        row.rowLine,
        row.scenario,
        row.examplesName,
      ),
    )!;

    analyzedRowCount += 1;
    const inputTuple = projectTuple(cells, bInfo.headerIndex, meta.inputColumns);
    const expectedTuple = projectTuple(cells, bInfo.headerIndex, meta.expectedColumns);

    const location: GherkinExampleRowLocation = {
      path: row.path,
      outlineLine: row.outlineLine,
      examplesLine: row.examplesLine,
      rowLine: row.rowLine,
      scenario: row.scenario,
      ...(row.examplesName ? { examplesName: row.examplesName } : {}),
    };

    for (const ref of row.references) {
      const rKey = refKey(ref);
      if (!uniquelyResolvedRefs.has(rKey)) continue;

      supportedRefs.add(rKey);
      expandedGroupsCount += 1;
      if (expandedGroupsCount > LIMIT) throw new Error(INVALID_INPUT);

      const groupKey = JSON.stringify([oKey, ref.kind, ref.identifier, inputTuple]);
      let group = groups.get(groupKey);
      if (!group) {
        group = {
          path: row.path,
          outlineLine: row.outlineLine,
          scenario: row.scenario,
          kind: ref.kind,
          identifier: ref.identifier,
          inputColumns: meta.inputColumns,
          expectedColumns: meta.expectedColumns,
          expectedBuckets: new Map<string, GherkinExampleRowLocation[]>(),
        };
        groups.set(groupKey, group);
      }

      const bucket = group.expectedBuckets.get(expectedTuple) ?? [];
      bucket.push(location);
      group.expectedBuckets.set(expectedTuple, bucket);
    }
  }

  let emittedVariantRows = 0;
  const conflicts: GherkinConflictingExampleOutcome[] = [];
  const conflictCountByRef = new Map<string, number>();

  for (const group of groups.values()) {
    if (group.expectedBuckets.size < 2) continue;

    const variants: GherkinExampleOutcomeVariant[] = [...group.expectedBuckets.values()]
      .map((rows) => {
        const sortedRows = [...rows].sort(compareLocation);
        emittedVariantRows += sortedRows.length;
        if (emittedVariantRows > LIMIT) throw new Error(INVALID_INPUT);
        return {
          rows: sortedRows,
          evidenceLevel: 'model_inferred' as const,
        };
      })
      .sort((a, b) => compareLocation(a.rows[0]!, b.rows[0]!));

    const rowCount = variants.reduce((sum, variant) => sum + variant.rows.length, 0);
    conflicts.push({
      path: group.path,
      outlineLine: group.outlineLine,
      scenario: group.scenario,
      kind: group.kind,
      identifier: group.identifier,
      inputColumns: group.inputColumns,
      expectedColumns: group.expectedColumns,
      rowCount,
      distinctExpectedCount: variants.length,
      variants,
      evidenceLevel: 'model_inferred',
    });

    const rKey = refKey(group);
    conflictCountByRef.set(rKey, (conflictCountByRef.get(rKey) ?? 0) + 1);
  }

  conflicts.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      compare(a.kind, b.kind) ||
      compare(a.identifier, b.identifier) ||
      compare(a.scenario, b.scenario) ||
      compareLocation(a.variants[0]!.rows[0]!, b.variants[0]!.rows[0]!),
  );

  diagnostics.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      (a.examplesLine ?? -1) - (b.examplesLine ?? -1) ||
      DIAG_ORDER[a.code] - DIAG_ORDER[b.code] ||
      compare(a.scenario, b.scenario) ||
      compare(a.examplesName ?? '', b.examplesName ?? ''),
  );

  const targets: GherkinConflictingExampleCoverageTarget[] = bindings.coverage.targets.map(
    (target) => {
      const rKey = refKey(target);
      const conflictCount = conflictCountByRef.get(rKey) ?? 0;
      if (target.status === 'ambiguous' || target.status === 'unknown') {
        return { ...target, conflictCount };
      }
      if (unsupportedRefs.has(rKey) && !supportedRefs.has(rKey)) {
        return {
          ...target,
          status: 'unknown',
          conflictCount,
        };
      }
      if (!input.inventoryComplete && target.status !== 'referenced') {
        return {
          ...target,
          status: 'unknown',
          conflictCount,
        };
      }
      return { ...target, conflictCount };
    },
  );

  return {
    version: GHERKIN_CONFLICTING_EXAMPLE_OUTCOMES_VERSION,
    conflicts,
    diagnostics,
    bindingDiagnostics: bindings.diagnostics,
    gaps: bindings.gaps,
    coverage: {
      version: GHERKIN_CONFLICTING_EXAMPLE_OUTCOMES_VERSION,
      targets,
    },
    correlation: bindings.correlation,
    summary: {
      outlineCount: input.outlines.length,
      usableRowCount: bindings.usableRows.length,
      analyzedRowCount,
      conflictCount: conflicts.length,
      diagnosticCount: diagnostics.length,
      bindingDiagnosticCount: bindings.diagnostics.length,
      evidenceLevel: 'model_inferred' as const,
    },
  };
}
