import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceScenario,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';
import {
  correlateRequirementScenarioCoverage,
  type RequirementScenarioLocation,
} from './requirement-scenario-coverage.js';

/** Offline validation of caller-parsed Gherkin Scenario Outline example bindings. */
export const GHERKIN_EXAMPLE_BINDINGS_VERSION = '1.1.0';

export interface GherkinOutlineStep {
  readonly line: number;
  /** Caller-parsed step text. Angle brackets not listed in `placeholders` stay literal. */
  readonly text: string;
  /** Caller-identified placeholder names referenced by this step. */
  readonly placeholders: readonly string[];
}

export interface GherkinExampleBindingRow {
  readonly line: number;
  readonly cells: readonly string[];
}

export interface GherkinExampleBindingBlock {
  readonly line: number;
  readonly name?: string;
  readonly references?: readonly RequirementTraceReference[];
  readonly headers: readonly string[];
  readonly rows: readonly GherkinExampleBindingRow[];
}

export interface GherkinExampleBindingOutline {
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  readonly steps: readonly GherkinOutlineStep[];
  readonly examples: readonly GherkinExampleBindingBlock[];
}

export type GherkinExampleBindingDiagnosticCode =
  | 'no_examples'
  | 'empty_examples'
  | 'duplicate_column'
  | 'missing_placeholder_binding'
  | 'ragged_row';

export interface GherkinUsableExampleRow {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly references: readonly RequirementTraceReference[];
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinExampleBindingLocation {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
}

/** Two usable rows with identical values for the outline's declared placeholders. */
export interface GherkinDuplicateExampleBinding {
  readonly scenario: string;
  readonly references: readonly RequirementTraceReference[];
  readonly first: GherkinExampleBindingLocation;
  readonly redundant: GherkinExampleBindingLocation;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinExampleBindingDiagnostic {
  readonly code: GherkinExampleBindingDiagnosticCode;
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number | null;
  readonly rowLine: number | null;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly references: readonly RequirementTraceReference[];
  readonly placeholder?: string;
  readonly stepLines?: readonly number[];
  readonly column?: string;
  readonly columnIndices?: readonly number[];
  readonly expectedColumns?: number;
  readonly actualColumns?: number;
  readonly message: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinRequirementBindingGap {
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number | null;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly codes: readonly GherkinExampleBindingDiagnosticCode[];
  readonly usableRowCount: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface GherkinExampleBindingCoverageTarget extends AuthorizedRequirementTraceTarget {
  readonly status: 'referenced' | 'uninstantiable' | 'unreferenced' | 'unknown' | 'ambiguous';
  readonly scenarios: readonly RequirementScenarioLocation[];
  readonly gaps: readonly GherkinRequirementBindingGap[];
  readonly candidates?: readonly AuthorizedRequirementTraceTarget[];
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin example bindings input';

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const boundedString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;
const validKind = (value: unknown): value is RequirementTraceTargetKind =>
  value === 'issue' || value === 'project_requirement';
const validIdentifier = (value: unknown): value is string =>
  text(value, 256) && /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test(value) && value.includes('/');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);

const CODE_ORDER: Record<GherkinExampleBindingDiagnosticCode, number> = {
  no_examples: 0,
  empty_examples: 1,
  duplicate_column: 2,
  missing_placeholder_binding: 3,
  ragged_row: 4,
};

function projectReference(value: unknown): RequirementTraceReference {
  if (!value || typeof value !== 'object') throw new Error(INVALID_INPUT);
  const candidate = value as Partial<RequirementTraceReference>;
  if (!validKind(candidate.kind) || !validIdentifier(candidate.identifier))
    throw new Error(INVALID_INPUT);
  return { kind: candidate.kind, identifier: candidate.identifier };
}

function projectAuthorizedTarget(value: unknown): AuthorizedRequirementTraceTarget {
  if (!value || typeof value !== 'object') throw new Error(INVALID_INPUT);
  const candidate = value as Partial<AuthorizedRequirementTraceTarget>;
  if (
    !validKind(candidate.kind) ||
    !validIdentifier(candidate.identifier) ||
    (candidate.source !== undefined && !text(candidate.source, 64))
  )
    throw new Error(INVALID_INPUT);
  return {
    kind: candidate.kind,
    identifier: candidate.identifier,
    ...(candidate.source === undefined ? {} : { source: candidate.source }),
  };
}

function collectUniqueReferences(
  references: readonly RequirementTraceReference[],
  counter: { rawReferences: number },
): Map<string, RequirementTraceReference> {
  if (!Array.isArray(references)) throw new Error(INVALID_INPUT);
  counter.rawReferences += references.length;
  if (counter.rawReferences > LIMIT) throw new Error(INVALID_INPUT);

  const unique = new Map<string, RequirementTraceReference>();
  for (const reference of references) {
    const projected = projectReference(reference);
    unique.set(refKey(projected), projected);
  }
  return unique;
}

function sortedReferences(
  outlineRefs: Map<string, RequirementTraceReference>,
  blockRefs?: Map<string, RequirementTraceReference>,
): RequirementTraceReference[] {
  const combined = new Map<string, RequirementTraceReference>(outlineRefs);
  if (blockRefs) {
    for (const [key, ref] of blockRefs) combined.set(key, ref);
  }
  return [...combined].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);
}

/**
 * Analyzes caller-parsed Gherkin Scenario Outline steps, placeholder names,
 * example headers, and data rows to distinguish usable instantiated examples
 * from requirement tags pointing at uninstantiable outlines or blocks.
 *
 * All outputs remain capped at `model_inferred` trace coverage and never imply
 * that any scenario executed or passed. Extra fields on `authorizedTargets`
 * are stripped before emitting results.
 */
export function analyzeGherkinExampleBindings(input: {
  readonly outlines: readonly GherkinExampleBindingOutline[];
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

  const counter = { rawReferences: 0 };
  let stepCount = 0;
  let placeholderCount = 0;
  let examplesCount = 0;
  let headerCount = 0;
  let rowCount = 0;
  let cellCount = 0;
  let expandedReferenceCount = 0;
  let duplicateComparisonCount = 0;

  const projectedTargets = input.authorizedTargets.map(projectAuthorizedTarget);

  const usableRows: GherkinUsableExampleRow[] = [];
  const duplicateExamples: GherkinDuplicateExampleBinding[] = [];
  const bindingSignatures = new Map<GherkinUsableExampleRow, string>();
  const diagnostics: GherkinExampleBindingDiagnostic[] = [];
  const gapMap = new Map<
    string,
    {
      readonly kind: RequirementTraceTargetKind;
      readonly identifier: string;
      readonly path: string;
      readonly outlineLine: number;
      readonly examplesLine: number | null;
      readonly scenario: string;
      readonly examplesName?: string;
      readonly codes: Set<GherkinExampleBindingDiagnosticCode>;
      usableRowCount: number;
    }
  >();

  const recordGap = (
    references: readonly RequirementTraceReference[],
    path: string,
    outlineLine: number,
    examplesLine: number | null,
    scenario: string,
    examplesName: string | undefined,
    code: GherkinExampleBindingDiagnosticCode,
    usableRowCount: number,
  ) => {
    for (const ref of references) {
      const key = JSON.stringify([
        ref.kind,
        ref.identifier,
        path,
        outlineLine,
        examplesLine,
        scenario,
        examplesName ?? '',
      ]);
      let entry = gapMap.get(key);
      if (!entry) {
        entry = {
          kind: ref.kind,
          identifier: ref.identifier,
          path,
          outlineLine,
          examplesLine,
          scenario,
          ...(examplesName ? { examplesName } : {}),
          codes: new Set<GherkinExampleBindingDiagnosticCode>(),
          usableRowCount,
        };
        gapMap.set(key, entry);
      }
      entry.codes.add(code);
      entry.usableRowCount = usableRowCount;
    }
  };

  for (const outline of input.outlines) {
    if (
      !outline ||
      typeof outline !== 'object' ||
      !pathValid(outline.path) ||
      !validLine(outline.line) ||
      !text(outline.name, 256) ||
      !Array.isArray(outline.steps) ||
      !Array.isArray(outline.examples)
    )
      throw new Error(INVALID_INPUT);

    stepCount += outline.steps.length;
    examplesCount += outline.examples.length;
    if (stepCount > LIMIT || examplesCount > LIMIT) throw new Error(INVALID_INPUT);

    const outlineRefs = collectUniqueReferences(outline.references, counter);
    const placeholderLines = new Map<string, Set<number>>();

    for (const step of outline.steps) {
      if (
        !step ||
        typeof step !== 'object' ||
        !validLine(step.line) ||
        !text(step.text, 1024) ||
        !Array.isArray(step.placeholders)
      )
        throw new Error(INVALID_INPUT);

      placeholderCount += step.placeholders.length;
      if (placeholderCount > LIMIT) throw new Error(INVALID_INPUT);

      for (const placeholder of step.placeholders) {
        if (!text(placeholder, 128)) throw new Error(INVALID_INPUT);
        let lines = placeholderLines.get(placeholder);
        if (!lines) {
          lines = new Set<number>();
          placeholderLines.set(placeholder, lines);
        }
        lines.add(step.line);
      }
    }

    const requiredPlaceholders = [...placeholderLines.keys()].sort(compare);

    if (outline.examples.length === 0) {
      const references = sortedReferences(outlineRefs);
      diagnostics.push({
        code: 'no_examples',
        path: outline.path,
        outlineLine: outline.line,
        examplesLine: null,
        rowLine: null,
        scenario: outline.name,
        references,
        message: 'Scenario Outline has no Examples blocks.',
        evidenceLevel: 'model_inferred',
      });
      recordGap(
        references,
        outline.path,
        outline.line,
        null,
        outline.name,
        undefined,
        'no_examples',
        0,
      );
      continue;
    }

    for (const block of outline.examples) {
      if (
        !block ||
        typeof block !== 'object' ||
        !validLine(block.line) ||
        (block.name !== undefined && !boundedString(block.name, 256)) ||
        !Array.isArray(block.headers) ||
        !Array.isArray(block.rows)
      )
        throw new Error(INVALID_INPUT);

      headerCount += block.headers.length;
      rowCount += block.rows.length;
      if (headerCount > LIMIT || rowCount > LIMIT) throw new Error(INVALID_INPUT);

      const blockRefs = collectUniqueReferences(block.references ?? [], counter);
      const references = sortedReferences(outlineRefs, blockRefs);
      const examplesName = block.name ? block.name : undefined;
      const blockDiagnostics: GherkinExampleBindingDiagnostic[] = [];

      const headerIndices = new Map<string, number[]>();
      for (let idx = 0; idx < block.headers.length; idx += 1) {
        const header = block.headers[idx];
        if (!text(header, 128)) throw new Error(INVALID_INPUT);
        let indices = headerIndices.get(header);
        if (!indices) {
          indices = [];
          headerIndices.set(header, indices);
        }
        indices.push(idx);
      }

      const duplicateColumns = [...headerIndices.entries()]
        .filter(([, indices]) => indices.length > 1)
        .sort(([a], [b]) => compare(a, b));

      for (const [column, indices] of duplicateColumns) {
        blockDiagnostics.push({
          code: 'duplicate_column',
          path: outline.path,
          outlineLine: outline.line,
          examplesLine: block.line,
          rowLine: null,
          scenario: outline.name,
          ...(examplesName ? { examplesName } : {}),
          references,
          column,
          columnIndices: indices,
          message: `Duplicate column header "${column}" in Examples block.`,
          evidenceLevel: 'model_inferred',
        });
      }

      for (const placeholder of requiredPlaceholders) {
        if (!headerIndices.has(placeholder)) {
          const stepLines = [...(placeholderLines.get(placeholder) ?? [])].sort((a, b) => a - b);
          blockDiagnostics.push({
            code: 'missing_placeholder_binding',
            path: outline.path,
            outlineLine: outline.line,
            examplesLine: block.line,
            rowLine: null,
            scenario: outline.name,
            ...(examplesName ? { examplesName } : {}),
            references,
            placeholder,
            stepLines,
            message: `Missing column binding for placeholder "${placeholder}".`,
            evidenceLevel: 'model_inferred',
          });
        }
      }

      if (block.rows.length === 0) {
        blockDiagnostics.push({
          code: 'empty_examples',
          path: outline.path,
          outlineLine: outline.line,
          examplesLine: block.line,
          rowLine: null,
          scenario: outline.name,
          ...(examplesName ? { examplesName } : {}),
          references,
          message: 'Examples block contains no data rows.',
          evidenceLevel: 'model_inferred',
        });
      }

      const blockBlocked =
        block.rows.length === 0 ||
        duplicateColumns.length > 0 ||
        blockDiagnostics.some((d) => d.code === 'missing_placeholder_binding');

      const blockUsableRows: GherkinUsableExampleRow[] = [];
      const expectedColumns = block.headers.length;

      for (const row of block.rows) {
        if (!row || typeof row !== 'object' || !validLine(row.line) || !Array.isArray(row.cells))
          throw new Error(INVALID_INPUT);

        cellCount += row.cells.length;
        if (cellCount > LIMIT) throw new Error(INVALID_INPUT);
        for (const cell of row.cells) {
          if (!boundedString(cell, 512)) throw new Error(INVALID_INPUT);
        }

        if (row.cells.length !== expectedColumns) {
          blockDiagnostics.push({
            code: 'ragged_row',
            path: outline.path,
            outlineLine: outline.line,
            examplesLine: block.line,
            rowLine: row.line,
            scenario: outline.name,
            ...(examplesName ? { examplesName } : {}),
            references,
            expectedColumns,
            actualColumns: row.cells.length,
            message: `Example row has ${row.cells.length} cell(s); expected ${expectedColumns}.`,
            evidenceLevel: 'model_inferred',
          });
          continue;
        }

        if (!blockBlocked) {
          expandedReferenceCount += references.length;
          if (expandedReferenceCount > LIMIT) throw new Error(INVALID_INPUT);
          const usableRow: GherkinUsableExampleRow = {
            path: outline.path,
            outlineLine: outline.line,
            examplesLine: block.line,
            rowLine: row.line,
            scenario: outline.name,
            ...(examplesName ? { examplesName } : {}),
            references,
            evidenceLevel: 'model_inferred',
          };
          blockUsableRows.push(usableRow);
          if (requiredPlaceholders.length > 0) {
            duplicateComparisonCount += requiredPlaceholders.length;
            if (duplicateComparisonCount > LIMIT) throw new Error(INVALID_INPUT);
            const values = requiredPlaceholders.map((placeholder) => {
              const index = block.headers.indexOf(placeholder);
              if (index < 0) throw new Error(INVALID_INPUT);
              return [placeholder, row.cells[index]];
            });
            bindingSignatures.set(usableRow, JSON.stringify(values));
          }
        }
      }

      for (const diag of blockDiagnostics) {
        diagnostics.push(diag);
        recordGap(
          references,
          outline.path,
          outline.line,
          block.line,
          outline.name,
          examplesName,
          diag.code,
          blockUsableRows.length,
        );
      }

      for (const usable of blockUsableRows) usableRows.push(usable);
    }
  }

  usableRows.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      a.examplesLine - b.examplesLine ||
      a.rowLine - b.rowLine ||
      compare(a.scenario, b.scenario) ||
      compare(a.examplesName ?? '', b.examplesName ?? ''),
  );

  const firstByBinding = new Map<string, GherkinUsableExampleRow>();
  for (const row of usableRows) {
    const signature = bindingSignatures.get(row);
    if (signature === undefined) continue;
    const key = JSON.stringify([
      row.path,
      row.outlineLine,
      row.scenario,
      row.references.map(refKey),
      signature,
    ]);
    const first = firstByBinding.get(key);
    if (!first) {
      firstByBinding.set(key, row);
      continue;
    }
    duplicateExamples.push({
      scenario: row.scenario,
      references: row.references,
      first: {
        path: first.path,
        outlineLine: first.outlineLine,
        examplesLine: first.examplesLine,
        rowLine: first.rowLine,
      },
      redundant: {
        path: row.path,
        outlineLine: row.outlineLine,
        examplesLine: row.examplesLine,
        rowLine: row.rowLine,
      },
      evidenceLevel: 'model_inferred',
    });
  }

  diagnostics.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      (a.examplesLine ?? -1) - (b.examplesLine ?? -1) ||
      CODE_ORDER[a.code] - CODE_ORDER[b.code] ||
      (a.rowLine ?? -1) - (b.rowLine ?? -1) ||
      compare(a.placeholder ?? '', b.placeholder ?? '') ||
      compare(a.column ?? '', b.column ?? '') ||
      compare(a.scenario, b.scenario) ||
      compare(a.examplesName ?? '', b.examplesName ?? ''),
  );

  const gaps: GherkinRequirementBindingGap[] = [...gapMap.values()]
    .map((entry) => ({
      kind: entry.kind,
      identifier: entry.identifier,
      path: entry.path,
      outlineLine: entry.outlineLine,
      examplesLine: entry.examplesLine,
      scenario: entry.scenario,
      ...(entry.examplesName ? { examplesName: entry.examplesName } : {}),
      codes: [...entry.codes].sort((a, b) => CODE_ORDER[a] - CODE_ORDER[b]),
      usableRowCount: entry.usableRowCount,
      evidenceLevel: 'model_inferred' as const,
    }))
    .sort(
      (a, b) =>
        compare(a.kind, b.kind) ||
        compare(a.identifier, b.identifier) ||
        compare(a.path, b.path) ||
        a.outlineLine - b.outlineLine ||
        (a.examplesLine ?? -1) - (b.examplesLine ?? -1) ||
        compare(a.scenario, b.scenario) ||
        compare(a.examplesName ?? '', b.examplesName ?? ''),
    );

  const gapsByRef = new Map<string, GherkinRequirementBindingGap[]>();
  for (const gap of gaps) {
    const key = refKey(gap);
    const list = gapsByRef.get(key) ?? [];
    list.push(gap);
    gapsByRef.set(key, list);
  }

  const scenarios: RequirementTraceScenario[] = usableRows.map((row) => ({
    path: row.path,
    line: row.rowLine,
    name: row.scenario,
    references: row.references,
  }));

  const correlation = correlateRequirementTraceLinks({
    scenarios,
    linkedTargets: projectedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const baseCoverage = correlateRequirementScenarioCoverage({
    scenarios,
    authorizedTargets: projectedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  const targets: GherkinExampleBindingCoverageTarget[] = baseCoverage.targets.map((target) => {
    const targetGaps = gapsByRef.get(refKey(target)) ?? [];
    if (target.status === 'ambiguous') {
      return {
        ...target,
        gaps: targetGaps,
      };
    }
    if (target.status === 'referenced') {
      return {
        ...target,
        gaps: targetGaps,
      };
    }
    if (targetGaps.length > 0) {
      return {
        ...target,
        status: 'uninstantiable',
        gaps: targetGaps,
      };
    }
    return {
      ...target,
      gaps: [],
    };
  });

  return {
    version: GHERKIN_EXAMPLE_BINDINGS_VERSION,
    usableRows,
    duplicateExamples,
    diagnostics,
    gaps,
    coverage: {
      version: GHERKIN_EXAMPLE_BINDINGS_VERSION,
      targets,
    },
    correlation: {
      resolved: correlation.resolved,
      ambiguous: correlation.ambiguous,
      missing: correlation.missing,
    },
  };
}
