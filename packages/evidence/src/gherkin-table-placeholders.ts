import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingOutline,
  type GherkinExampleBindingDiagnostic,
} from './gherkin-example-bindings.js';
import type { AuthorizedRequirementTraceTarget } from './requirement-trace-links.js';

/** Offline placeholder checks for caller-parsed step arguments. */
export const GHERKIN_TABLE_PLACEHOLDERS_VERSION = '1.0.0';

export interface GherkinStepArgument {
  readonly kind: 'data_table' | 'doc_string';
  /** Source line of this argument, or of its table row. */
  readonly line: number;
  /** Present for a data table row. */
  readonly row?: number;
  /** Present for a data table cell. */
  readonly column?: number;
  /** Caller-identified placeholders in this location. */
  readonly placeholders: readonly string[];
}

export interface GherkinTablePlaceholderStep {
  readonly line: number;
  readonly text: string;
  readonly placeholders: readonly string[];
  /** Omitted means argument inventory is unknown; [] means known to be empty. */
  readonly arguments?: readonly GherkinStepArgument[];
}

export type GherkinTablePlaceholderOutline = Omit<GherkinExampleBindingOutline, 'steps'> & {
  readonly steps: readonly GherkinTablePlaceholderStep[];
};

export type GherkinTablePlaceholderDiagnostic =
  | (GherkinExampleBindingDiagnostic & {
      readonly argumentKind?: GherkinStepArgument['kind'];
      readonly argumentLine?: number;
      readonly argumentRow?: number;
      readonly argumentColumn?: number;
    })
  | {
      readonly code: 'argument_inventory_unknown';
      readonly path: string;
      readonly outlineLine: number;
      readonly examplesLine: number;
      readonly rowLine: number;
      readonly scenario: string;
      readonly examplesName?: string;
      readonly argumentStepLine: number;
      readonly message: string;
      readonly evidenceLevel: 'model_inferred';
    };

const LIMIT = 10000;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Analyze explicit placeholders without parsing or expanding source strings. */
export function analyzeGherkinTablePlaceholders(input: {
  readonly outlines: readonly GherkinTablePlaceholderOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  /** undefined means the caller did not establish whether the inventory is complete. */
  readonly inventoryComplete?: boolean;
}) {
  if (
    !input ||
    (typeof input.inventoryComplete !== 'undefined' && typeof input.inventoryComplete !== 'boolean')
  )
    throw new Error('Invalid gherkin table placeholders input');

  let argumentCount = 0;
  let placeholderCount = 0;
  const normalized: GherkinExampleBindingOutline[] = input.outlines.map((outline) => ({
    ...outline,
    steps: outline.steps.map((step, stepIndex) => {
      const args = step.arguments;
      if (args !== undefined && !Array.isArray(args))
        throw new Error('Invalid gherkin table placeholders input');
      argumentCount += args?.length ?? 0;
      placeholderCount +=
        step.placeholders.length + (args ?? []).reduce((n, arg) => n + arg.placeholders.length, 0);
      if (argumentCount > LIMIT || placeholderCount > LIMIT)
        throw new Error('Invalid gherkin table placeholders input');
      let unknownInventoryMarker: string | undefined;
      if (args === undefined) {
        const occupied = new Set([
          ...step.placeholders,
          ...(outline.examples ?? []).flatMap((block) => block.headers),
        ]);
        unknownInventoryMarker = `__ctr_unknown_argument_inventory_${step.line}_${stepIndex}`;
        while (occupied.has(unknownInventoryMarker)) unknownInventoryMarker += '_';
      }
      return {
        line: step.line,
        text: step.text,
        placeholders: [
          ...step.placeholders,
          ...(args ?? []).flatMap((arg) => arg.placeholders),
          ...(unknownInventoryMarker === undefined ? [] : [unknownInventoryMarker]),
        ],
      };
    }),
  }));

  const base = analyzeGherkinExampleBindings({
    outlines: normalized,
    authorizedTargets: input.authorizedTargets,
    inventoryComplete: input.inventoryComplete ?? false,
  });
  const diagnostics: GherkinTablePlaceholderDiagnostic[] = base.diagnostics.filter(
    (diagnostic) => diagnostic.code !== 'missing_placeholder_binding',
  );
  let emittedDiagnosticCount = diagnostics.length;
  const rowCount =
    base.usableRows.length + base.diagnostics.filter((item) => item.code === 'ragged_row').length;
  if (rowCount > LIMIT) throw new Error('Invalid gherkin table placeholders input');

  for (const outline of input.outlines) {
    for (const step of outline.steps) {
      if (step.arguments === undefined) {
        for (const block of outline.examples) {
          for (const row of block.rows) {
            emittedDiagnosticCount += 1;
            if (emittedDiagnosticCount > LIMIT)
              throw new Error('Invalid gherkin table placeholders input');
            diagnostics.push({
              code: 'argument_inventory_unknown',
              path: outline.path,
              outlineLine: outline.line,
              examplesLine: block.line,
              rowLine: row.line,
              scenario: outline.name,
              ...(block.name ? { examplesName: block.name } : {}),
              argumentStepLine: step.line,
              message: 'Step argument inventory is unknown.',
              evidenceLevel: 'model_inferred',
            });
          }
        }
        continue;
      }
      for (const argument of step.arguments) {
        if (
          !Number.isSafeInteger(argument.line) ||
          argument.line < 1 ||
          (argument.row !== undefined &&
            (!Number.isSafeInteger(argument.row) || argument.row < 0)) ||
          (argument.column !== undefined &&
            (!Number.isSafeInteger(argument.column) || argument.column < 0)) ||
          !Array.isArray(argument.placeholders)
        )
          throw new Error('Invalid gherkin table placeholders input');
        for (const placeholder of new Set(argument.placeholders)) {
          for (const block of outline.examples) {
            if (block.headers.includes(placeholder)) continue;
            const references = [
              ...new Map(
                [...outline.references, ...(block.references ?? [])].map((reference) => [
                  JSON.stringify([reference.kind, reference.identifier]),
                  { kind: reference.kind, identifier: reference.identifier },
                ]),
              ).values(),
            ].sort((a, b) => compare(a.kind, b.kind) || compare(a.identifier, b.identifier));
            for (const row of block.rows) {
              emittedDiagnosticCount += 1;
              if (emittedDiagnosticCount > LIMIT)
                throw new Error('Invalid gherkin table placeholders input');
              diagnostics.push({
                code: 'missing_placeholder_binding',
                path: outline.path,
                outlineLine: outline.line,
                examplesLine: block.line,
                rowLine: row.line,
                scenario: outline.name,
                ...(block.name ? { examplesName: block.name } : {}),
                references,
                placeholder,
                stepLines: [step.line],
                argumentKind: argument.kind,
                argumentLine: argument.line,
                ...(argument.row === undefined ? {} : { argumentRow: argument.row }),
                ...(argument.column === undefined ? {} : { argumentColumn: argument.column }),
                message: `Missing column binding for placeholder "${placeholder}" at step argument location.`,
                evidenceLevel: 'model_inferred',
              });
            }
          }
        }
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      (a.examplesLine ?? -1) - (b.examplesLine ?? -1) ||
      (a.rowLine ?? -1) - (b.rowLine ?? -1) ||
      compare(a.code, b.code) ||
      compare(
        'placeholder' in a ? (a.placeholder ?? '') : '',
        'placeholder' in b ? (b.placeholder ?? '') : '',
      ) ||
      ('argumentLine' in a ? a.argumentLine : 0) - ('argumentLine' in b ? b.argumentLine : 0),
  );

  return { ...base, version: GHERKIN_TABLE_PLACEHOLDERS_VERSION, diagnostics };
}
