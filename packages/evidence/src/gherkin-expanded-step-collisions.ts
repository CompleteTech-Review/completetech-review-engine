import { createHash } from 'node:crypto';
import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingOutline,
  type GherkinExampleBindingRow,
  type GherkinUsableExampleRow,
} from './gherkin-example-bindings.js';

export const GHERKIN_EXPANDED_STEP_COLLISIONS_VERSION = '1.0.0';

export interface GherkinExpandedStepCollisionRow {
  readonly examplesLine: number;
  readonly rowLine: number;
  /** Rows with the same tuple index contain identical values in every column. */
  readonly inputTupleIndex: number;
}

export interface GherkinExpandedStepCollision {
  readonly path: string;
  readonly outlineLine: number;
  readonly scenario: string;
  readonly references: GherkinUsableExampleRow['references'];
  /** Opaque digest of the ordered, full expanded step sequence. */
  readonly expandedStepFingerprint: string;
  readonly unusedColumns: readonly string[];
  readonly inputTuples: readonly {
    readonly index: number;
    readonly rows: readonly GherkinExpandedStepCollisionRow[];
  }[];
  readonly evidenceLevel: 'model_inferred';
}

const LIMIT = 10000;
const INVALID_INPUT = 'Invalid gherkin expanded step collisions input';
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const referenceKey = (references: GherkinUsableExampleRow['references']) =>
  JSON.stringify(references.map(({ kind, identifier }) => [kind, identifier]));
const locationKey = (row: GherkinUsableExampleRow) =>
  JSON.stringify([row.path, row.outlineLine, row.examplesLine, row.rowLine]);

function substituteOnce(
  step: GherkinExampleBindingOutline['steps'][number],
  values: Map<string, string>,
) {
  const names = new Set(step.placeholders);
  return step.text.replace(/<([^<>]+)>/g, (token, name: string) =>
    names.has(name) && values.has(name) ? values.get(name)! : token,
  );
}

/** Finds distinct usable Examples tuples that produce the same ordered step sequence. */
export function findGherkinExpandedStepCollisions(input: {
  readonly outlines: readonly GherkinExampleBindingOutline[];
}) {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.outlines) ||
    input.outlines.length > LIMIT
  )
    throw new Error(INVALID_INPUT);
  const outlines = input.outlines as readonly GherkinExampleBindingOutline[];

  const validation = analyzeGherkinExampleBindings({
    outlines,
    authorizedTargets: [],
    inventoryComplete: false,
  });
  const usableByLocation = new Map(validation.usableRows.map((row) => [locationKey(row), row]));
  const groups = new Map<
    string,
    {
      path: string;
      outlineLine: number;
      scenario: string;
      references: GherkinUsableExampleRow['references'];
      expandedSteps: readonly string[];
      unusedColumns: readonly string[];
      tuples: Map<string, { index: number; rows: GherkinExpandedStepCollisionRow[] }>;
    }
  >();

  for (const outline of outlines) {
    for (const block of outline.examples) {
      const headers = block.headers;
      const used = new Set(outline.steps.flatMap((step) => step.placeholders));
      const unusedColumns = headers.filter((header) => !used.has(header)).sort(compare);
      for (const row of block.rows as readonly GherkinExampleBindingRow[]) {
        const usable = usableByLocation.get(
          JSON.stringify([outline.path, outline.line, block.line, row.line]),
        );
        if (!usable) continue;
        const values = new Map(headers.map((header, index) => [header, row.cells[index]!]));
        const expandedSteps = outline.steps.map((step) => substituteOnce(step, values));
        const sequence = JSON.stringify(expandedSteps);
        const scopeKey = JSON.stringify([
          outline.path,
          outline.line,
          referenceKey(usable.references),
          sequence,
        ]);
        let group = groups.get(scopeKey);
        if (!group) {
          group = {
            path: outline.path,
            outlineLine: outline.line,
            scenario: outline.name,
            references: usable.references,
            expandedSteps,
            unusedColumns,
            tuples: new Map(),
          };
          groups.set(scopeKey, group);
        } else {
          group.unusedColumns = [...new Set([...group.unusedColumns, ...unusedColumns])].sort(
            compare,
          );
        }
        const tupleKey = JSON.stringify([...values.entries()].sort(([a], [b]) => compare(a, b)));
        let tuple = group.tuples.get(tupleKey);
        if (!tuple) {
          tuple = { index: group.tuples.size, rows: [] };
          group.tuples.set(tupleKey, tuple);
        }
        tuple.rows.push({
          examplesLine: block.line,
          rowLine: row.line,
          inputTupleIndex: tuple.index,
        });
      }
    }
  }

  const collisions: GherkinExpandedStepCollision[] = [...groups.values()]
    .filter((group) => group.tuples.size > 1)
    .map((group) => ({
      path: group.path,
      outlineLine: group.outlineLine,
      scenario: group.scenario,
      references: group.references,
      expandedStepFingerprint: hash(JSON.stringify(group.expandedSteps)),
      unusedColumns: group.unusedColumns,
      inputTuples: [...group.tuples.values()].map(({ index, rows }) => ({
        index,
        rows: rows.sort((a, b) => a.examplesLine - b.examplesLine || a.rowLine - b.rowLine),
      })),
      evidenceLevel: 'model_inferred' as const,
    }))
    .sort(
      (a, b) =>
        compare(a.path, b.path) ||
        a.outlineLine - b.outlineLine ||
        compare(a.expandedStepFingerprint, b.expandedStepFingerprint),
    );

  return {
    version: GHERKIN_EXPANDED_STEP_COLLISIONS_VERSION,
    evidenceLevel: 'model_inferred' as const,
    representsTestExecution: false as const,
    collisions,
    diagnostics: validation.diagnostics,
  };
}
