import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingBlock,
  type GherkinExampleBindingOutline,
  type GherkinOutlineStep,
} from './gherkin-example-bindings.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
} from './requirement-trace-links.js';

/** Offline comparison of expanded Scenario Outline steps and step data tables. */
export const GHERKIN_OUTLINE_DATA_TABLE_COLLISIONS_VERSION = '1.0.0';
export const MAX_REPORTED_PAIRS = 5000;
const MAX_SPANS = 10000;
const MAX_EXPANSIONS = 10000;
const MAX_EXPANDED_CHARS = 250000;
const INVALID_INPUT = 'Invalid gherkin outline data table collision input';

export interface GherkinDataTableCell {
  readonly text: string;
  readonly placeholders?: readonly string[];
  readonly placeholderSpans?: readonly {
    readonly start: number;
    readonly end: number;
    readonly name: string;
  }[];
}

export interface GherkinDataTableStep extends GherkinOutlineStep {
  /** Placeholder declarations cover both step text and table cells. */
  readonly placeholderSpans: readonly {
    readonly start: number;
    readonly end: number;
    readonly name: string;
  }[];
  readonly argumentKind: 'none' | 'data_table' | 'doc_string' | 'unknown';
  readonly dataTable?: {
    readonly rows: readonly { readonly cells: readonly GherkinDataTableCell[] }[];
  };
}

export interface GherkinDataTableCollisionOutline extends Omit<
  GherkinExampleBindingOutline,
  'steps'
> {
  readonly steps: readonly GherkinDataTableStep[];
}

export interface GherkinDataTableCollisionCoordinate {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validString = (value: unknown, max: number) =>
  typeof value === 'string' && value.length <= max;
const validName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;
const validOffset = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const coordinateKey = (row: GherkinDataTableCollisionCoordinate) =>
  JSON.stringify([
    row.path,
    row.outlineLine,
    row.examplesLine,
    row.rowLine,
    row.scenario,
    row.examplesName ?? '',
  ]);

function expand(
  value: string,
  placeholders: readonly string[],
  spans: readonly { readonly start: number; readonly end: number; readonly name: string }[],
  row: ReadonlyMap<string, string>,
  budget: { expansions: number; chars: number; spans: number },
  requireEveryPlaceholder = true,
): string {
  if (!Array.isArray(placeholders) || !Array.isArray(spans)) throw new Error(INVALID_INPUT);
  if (placeholders.some((name) => !validName(name))) throw new Error(INVALID_INPUT);
  budget.spans += spans.length;
  if (budget.spans > MAX_SPANS) throw new Error(INVALID_INPUT);
  const declared = new Set(placeholders);
  const seen = new Set<string>();
  let previousEnd = 0;
  let result = '';
  for (const span of spans) {
    if (
      !span ||
      !validOffset(span.start) ||
      !validOffset(span.end) ||
      span.start < previousEnd ||
      span.end <= span.start ||
      span.end > value.length ||
      !validName(span.name) ||
      !declared.has(span.name) ||
      value.slice(span.start, span.end) !== `<${span.name}>`
    )
      throw new Error(INVALID_INPUT);
    const replacement = row.get(span.name);
    if (replacement === undefined) throw new Error(INVALID_INPUT);
    result += value.slice(previousEnd, span.start) + replacement;
    previousEnd = span.end;
    seen.add(span.name);
  }
  result += value.slice(previousEnd);
  if (requireEveryPlaceholder && placeholders.some((name) => !seen.has(name)))
    throw new Error(INVALID_INPUT);
  budget.expansions += 1;
  budget.chars += result.length;
  if (
    budget.expansions > MAX_EXPANSIONS ||
    budget.chars > MAX_EXPANDED_CHARS ||
    result.length > 8192
  )
    throw new Error(INVALID_INPUT);
  return result;
}

/** Compares parsed table inputs within the same outline and effective requirement scope. */
export function analyzeGherkinOutlineDataTableCollisions(input: {
  readonly outlines: readonly GherkinDataTableCollisionOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.outlines) ||
    !Array.isArray(input.authorizedTargets) ||
    typeof input.inventoryComplete !== 'boolean'
  )
    throw new Error(INVALID_INPUT);

  const bindings = analyzeGherkinExampleBindings({
    outlines: input.outlines,
    authorizedTargets: input.authorizedTargets,
    inventoryComplete: input.inventoryComplete,
  });
  const outlineMap = new Map<string, GherkinDataTableCollisionOutline>();
  for (const outline of input.outlines) {
    const key = JSON.stringify([outline.path, outline.line, outline.name]);
    if (outlineMap.has(key) || !Array.isArray(outline.steps)) throw new Error(INVALID_INPUT);
    outlineMap.set(key, outline);
  }

  const grouped = new Map<
    string,
    {
      references: readonly RequirementTraceReference[];
      rows: { coordinate: GherkinDataTableCollisionCoordinate; signature: string }[];
      signatures: Set<string>;
    }
  >();
  const budget = { expansions: 0, chars: 0, spans: 0 };
  const skipped = new Map<
    string,
    {
      path: string;
      outlineLine: number;
      scenario: string;
      reason: string;
      stepLines: number[];
      evidenceLevel: 'model_inferred';
    }
  >();

  for (const usable of bindings.usableRows) {
    const outline = outlineMap.get(
      JSON.stringify([usable.path, usable.outlineLine, usable.scenario]),
    );
    if (!outline) continue;
    const unsupported = outline.steps.filter(
      (step) => step.argumentKind !== 'none' && step.argumentKind !== 'data_table',
    );
    if (outline.steps.length === 0 || unsupported.length > 0) {
      const reason = outline.steps.length === 0 ? 'no_steps' : 'unsupported_step_argument';
      const key = JSON.stringify([usable.path, usable.outlineLine, reason]);
      skipped.set(key, {
        path: usable.path,
        outlineLine: usable.outlineLine,
        scenario: usable.scenario,
        reason,
        stepLines: unsupported.map((step) => step.line).sort((a, b) => a - b),
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    const block = outline.examples.find((candidate) => candidate.line === usable.examplesLine) as
      GherkinExampleBindingBlock | undefined;
    const sourceRow = block?.rows.find((candidate) => candidate.line === usable.rowLine);
    if (!block || !sourceRow) continue;
    const values = new Map(block.headers.map((header, index) => [header, sourceRow.cells[index]!]));
    const unresolvedTableBinding = outline.steps.some((step) =>
      step.dataTable?.rows.some((tableRow) =>
        tableRow.cells.some(
          (cell) =>
            (cell.placeholders ?? []).some((name) => !values.has(name)) ||
            (cell.placeholderSpans ?? []).some((span) => !values.has(span.name)),
        ),
      ),
    );
    if (unresolvedTableBinding) continue;
    const expandedSteps: unknown[] = [];
    for (const step of outline.steps) {
      const expandedText = expand(
        step.text,
        step.placeholders,
        step.placeholderSpans,
        values,
        budget,
        step.argumentKind !== 'data_table',
      );
      if (step.argumentKind === 'data_table') {
        const table = step.dataTable;
        if (!table || !Array.isArray(table.rows)) throw new Error(INVALID_INPUT);
        const expandedRows = table.rows.map((tableRow) => {
          if (!tableRow || !Array.isArray(tableRow.cells)) throw new Error(INVALID_INPUT);
          return tableRow.cells.map((cell: GherkinDataTableCell) => {
            if (!cell || !validString(cell.text, 512)) throw new Error(INVALID_INPUT);
            return expand(
              cell.text,
              cell.placeholders ?? [],
              cell.placeholderSpans ?? [],
              values,
              budget,
            );
          });
        });
        const declared = new Set(step.placeholders);
        const found = new Set(step.placeholderSpans.map((span) => span.name));
        for (const tableRow of table.rows)
          for (const cell of tableRow.cells) {
            for (const name of cell.placeholders ?? []) declared.add(name);
            for (const span of cell.placeholderSpans ?? []) found.add(span.name);
          }
        if (declared.size !== found.size || [...declared].some((name) => !found.has(name)))
          throw new Error(INVALID_INPUT);
        expandedSteps.push([expandedText, expandedRows]);
      } else {
        if (step.dataTable !== undefined) throw new Error(INVALID_INPUT);
        expandedSteps.push([expandedText, null]);
      }
    }
    const inputCells = JSON.stringify(
      block.headers.map((header, index) => [header, sourceRow.cells[index]]),
    );
    const groupKey = JSON.stringify([
      usable.path,
      usable.outlineLine,
      usable.scenario,
      usable.references.map(({ kind, identifier }) => [kind, identifier]),
      expandedSteps,
    ]);
    const group = grouped.get(groupKey) ?? {
      references: usable.references,
      rows: [],
      signatures: new Set<string>(),
    };
    group.signatures.add(inputCells);
    group.rows.push({
      coordinate: {
        path: usable.path,
        outlineLine: usable.outlineLine,
        examplesLine: usable.examplesLine,
        rowLine: usable.rowLine,
        scenario: usable.scenario,
        ...(usable.examplesName ? { examplesName: usable.examplesName } : {}),
      },
      signature: inputCells,
    });
    grouped.set(groupKey, group);
  }

  const collisionGroups = [...grouped.values()]
    .filter((group) => group.rows.length > 1 && group.signatures.size > 1)
    .map((group) => ({
      ...group,
      rows: group.rows.sort((a, b) =>
        compare(coordinateKey(a.coordinate), coordinateKey(b.coordinate)),
      ),
    }))
    .sort((a, b) =>
      compare(coordinateKey(a.rows[0]!.coordinate), coordinateKey(b.rows[0]!.coordinate)),
    );
  let remaining = MAX_REPORTED_PAIRS;
  const collisions = collisionGroups
    .map((group) => {
      const pairs: {
        first: GherkinDataTableCollisionCoordinate;
        second: GherkinDataTableCollisionCoordinate;
      }[] = [];
      const signatureGroups = new Map<string, typeof group.rows>();
      for (const row of group.rows) {
        const sameInput = signatureGroups.get(row.signature) ?? [];
        sameInput.push(row);
        signatureGroups.set(row.signature, sameInput);
      }
      const signatureRows = [...signatureGroups.values()];
      const rowTotal = group.rows.length;
      const sameSignaturePairs = signatureRows.reduce(
        (sum, rows) => sum + (rows.length * (rows.length - 1)) / 2,
        0,
      );
      const totalPairs = (rowTotal * (rowTotal - 1)) / 2 - sameSignaturePairs;
      for (let left = 0; left < signatureRows.length && remaining > 0; left += 1) {
        for (let right = left + 1; right < signatureRows.length && remaining > 0; right += 1) {
          for (const first of signatureRows[left]!) {
            for (const second of signatureRows[right]!) {
              if (remaining === 0) break;
              const ordered =
                compare(coordinateKey(first.coordinate), coordinateKey(second.coordinate)) <= 0
                  ? ([first.coordinate, second.coordinate] as const)
                  : ([second.coordinate, first.coordinate] as const);
              pairs.push({ first: ordered[0], second: ordered[1] });
              remaining -= 1;
            }
            if (remaining === 0) break;
          }
        }
      }
      pairs.sort(
        (a, b) =>
          compare(coordinateKey(a.first), coordinateKey(b.first)) ||
          compare(coordinateKey(a.second), coordinateKey(b.second)),
      );
      return {
        references: group.references,
        pairs,
        pairsTruncated: totalPairs > pairs.length,
        evidenceLevel: 'model_inferred' as const,
      };
    })
    .filter((group) => group.pairs.length > 0);

  return {
    version: GHERKIN_OUTLINE_DATA_TABLE_COLLISIONS_VERSION,
    collisions,
    skippedOutlines: [...skipped.values()].sort(
      (a, b) => compare(a.path, b.path) || a.outlineLine - b.outlineLine,
    ),
  };
}
