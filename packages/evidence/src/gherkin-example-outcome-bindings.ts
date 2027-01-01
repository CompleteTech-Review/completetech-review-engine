import {
  analyzeGherkinExampleBindings,
  type GherkinExampleBindingOutline,
} from './gherkin-example-bindings.js';
import type { RequirementTraceReference } from './requirement-trace-links.js';

export const GHERKIN_EXAMPLE_OUTCOME_BINDINGS_VERSION = '1.0.0';

type ResolvedKeyword = 'given' | 'when' | 'then' | 'unknown';
type SourceKeyword = 'given' | 'when' | 'then' | 'and' | 'but' | 'star';

export interface GherkinOutcomeBindingStep {
  readonly line: number;
  readonly text: string;
  readonly placeholders: readonly string[];
  /** Caller-classified keyword, following Gherkin step outcome conventions. */
  readonly keyword?: SourceKeyword;
  /** Caller-resolved inherited keyword; only `then` placeholders are assertions. */
  readonly resolvedKeyword?: ResolvedKeyword;
}

export type GherkinOutcomeBindingOutline = Omit<GherkinExampleBindingOutline, 'steps'> & {
  readonly steps: readonly GherkinOutcomeBindingStep[];
};

export interface GherkinExampleOutcomeLocation {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
}

export interface GherkinExampleOutcomeConflict {
  readonly scenario: string;
  readonly first: GherkinExampleOutcomeLocation;
  readonly second: GherkinExampleOutcomeLocation;
  readonly references: readonly RequirementTraceReference[];
  readonly evidenceLevel: 'model_inferred';
}

/** Detects caller-classified contradictory outcomes for identical outline inputs. */
export function analyzeGherkinExampleOutcomeBindings(input: {
  readonly outlines: readonly GherkinOutcomeBindingOutline[];
  readonly authorizedTargets: Parameters<
    typeof analyzeGherkinExampleBindings
  >[0]['authorizedTargets'];
  readonly inventoryComplete: boolean;
}) {
  const validSourceKeyword = (value: unknown) =>
    value === 'given' ||
    value === 'when' ||
    value === 'then' ||
    value === 'and' ||
    value === 'but' ||
    value === 'star';
  const validResolvedKeyword = (value: unknown) =>
    value === 'given' || value === 'when' || value === 'then' || value === 'unknown';
  for (const outline of input.outlines) {
    for (const step of outline.steps) {
      if ((step.keyword === undefined) !== (step.resolvedKeyword === undefined)) {
        throw new Error('Invalid gherkin example outcome bindings input');
      }
      if (
        step.keyword !== undefined &&
        (!validSourceKeyword(step.keyword) || !validResolvedKeyword(step.resolvedKeyword))
      ) {
        throw new Error('Invalid gherkin example outcome bindings input');
      }
      if (
        (step.keyword === 'given' || step.keyword === 'when' || step.keyword === 'then') &&
        step.keyword !== step.resolvedKeyword
      ) {
        throw new Error('Invalid gherkin example outcome bindings input');
      }
    }
  }
  const bindingAnalysis = analyzeGherkinExampleBindings(input);
  const conflicts: GherkinExampleOutcomeConflict[] = [];

  for (const outline of input.outlines) {
    const setupAction = new Set<string>();
    const assertions = new Set<string>();
    for (const step of outline.steps) {
      if (step.resolvedKeyword === 'then') {
        for (const placeholder of step.placeholders) assertions.add(placeholder);
      } else if (step.resolvedKeyword === 'given' || step.resolvedKeyword === 'when') {
        for (const placeholder of step.placeholders) setupAction.add(placeholder);
      }
    }
    const setupPlaceholders = [...setupAction].sort();
    const assertionPlaceholders = [...assertions].sort();
    if (setupPlaceholders.length === 0 || assertionPlaceholders.length === 0) continue;

    const blocksByLine = new Map(outline.examples.map((block) => [block.line, block]));
    const usableRows = bindingAnalysis.usableRows.filter(
      (row) => row.path === outline.path && row.outlineLine === outline.line,
    );
    const groups = new Map<
      string,
      {
        input: readonly string[];
        rows: {
          location: GherkinExampleOutcomeLocation;
          expected: readonly string[];
          refs: readonly RequirementTraceReference[];
        }[];
      }
    >();

    for (const row of usableRows) {
      const block = blocksByLine.get(row.examplesLine);
      const sourceRow = block?.rows.find((candidate) => candidate.line === row.rowLine);
      if (!block || !sourceRow) continue;
      const values = new Map(
        block.headers.map((header, index) => [header, sourceRow.cells[index]!]),
      );
      const inputTuple = setupPlaceholders.map((placeholder) => values.get(placeholder)!);
      const expectedTuple = assertionPlaceholders.map((placeholder) => values.get(placeholder)!);
      const key = JSON.stringify(inputTuple);
      const group = groups.get(key) ?? { input: inputTuple, rows: [] };
      group.rows.push({
        location: {
          path: row.path,
          outlineLine: row.outlineLine,
          examplesLine: row.examplesLine,
          rowLine: row.rowLine,
          scenario: row.scenario,
          ...(row.examplesName ? { examplesName: row.examplesName } : {}),
        },
        expected: expectedTuple,
        refs: row.references,
      });
      groups.set(key, group);
    }

    for (const group of groups.values()) {
      const firstByExpected = new Map<string, (typeof group.rows)[number]>();
      for (const row of group.rows) {
        const expectedKey = JSON.stringify(row.expected);
        const first = [...firstByExpected.entries()].find(([key]) => key !== expectedKey)?.[1];
        if (first) {
          const references = new Map<string, RequirementTraceReference>();
          const authorized = new Set(
            input.authorizedTargets.map((target) =>
              JSON.stringify([target.kind, target.identifier]),
            ),
          );
          for (const reference of [...first.refs, ...row.refs]) {
            if (!authorized.has(JSON.stringify([reference.kind, reference.identifier]))) continue;
            references.set(JSON.stringify([reference.kind, reference.identifier]), reference);
          }
          conflicts.push({
            scenario: outline.name,
            first: first.location,
            second: row.location,
            references: [...references.values()].sort((a, b) =>
              JSON.stringify([a.kind, a.identifier]).localeCompare(
                JSON.stringify([b.kind, b.identifier]),
              ),
            ),
            evidenceLevel: 'model_inferred',
          });
        } else if (!firstByExpected.has(expectedKey)) {
          firstByExpected.set(expectedKey, row);
        }
      }
    }
  }

  conflicts.sort(
    (a, b) =>
      a.first.path.localeCompare(b.first.path) ||
      a.first.outlineLine - b.first.outlineLine ||
      a.first.examplesLine - b.first.examplesLine ||
      a.first.rowLine - b.first.rowLine ||
      a.second.examplesLine - b.second.examplesLine ||
      a.second.rowLine - b.second.rowLine,
  );
  return {
    version: GHERKIN_EXAMPLE_OUTCOME_BINDINGS_VERSION,
    evidenceLevel: 'model_inferred' as const,
    conflicts,
    bindingAnalysis,
  };
}
