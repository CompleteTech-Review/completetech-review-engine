import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceReference,
  type RequirementTraceScenario,
  type RequirementTraceTargetKind,
} from './requirement-trace-links.js';

/** Offline expansion and correlation of parsed Gherkin Scenario Outline rows. */
export const GHERKIN_OUTLINE_TRACE_VERSION = '1.0.0';

export interface GherkinOutlineExampleRow {
  readonly line: number;
}

export interface GherkinOutlineExamplesBlock {
  readonly line: number;
  readonly name?: string;
  readonly references: readonly RequirementTraceReference[];
  readonly rows: readonly GherkinOutlineExampleRow[];
}

export interface GherkinScenarioOutline {
  readonly path: string;
  readonly line: number;
  readonly name: string;
  readonly references: readonly RequirementTraceReference[];
  readonly examples: readonly GherkinOutlineExamplesBlock[];
}

export interface GherkinOutlineTraceRowLocation {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly references: readonly RequirementTraceReference[];
}

const LIMIT = 10000;
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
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

function projectReference(value: unknown): RequirementTraceReference {
  if (!value || typeof value !== 'object') throw new Error('Invalid gherkin outline trace input');
  const candidate = value as Partial<RequirementTraceReference>;
  if (!validKind(candidate.kind) || !validIdentifier(candidate.identifier))
    throw new Error('Invalid gherkin outline trace input');
  return { kind: candidate.kind, identifier: candidate.identifier };
}

function collectUniqueReferences(
  references: readonly RequirementTraceReference[],
  counter: { rawReferences: number },
): Map<string, RequirementTraceReference> {
  if (!Array.isArray(references)) throw new Error('Invalid gherkin outline trace input');
  counter.rawReferences += references.length;
  if (counter.rawReferences > LIMIT) throw new Error('Invalid gherkin outline trace input');

  const unique = new Map<string, RequirementTraceReference>();
  for (const reference of references) {
    const projected = projectReference(reference);
    unique.set(refKey(projected), projected);
  }
  return unique;
}

/**
 * Expands caller-parsed Gherkin Scenario Outline locations and Examples blocks
 * into row-level scenarios and correlates them via correlateRequirementTraceLinks.
 *
 * The caller must parse raw feature files, normalize requirement references,
 * authenticate and authorize linkedTargets, and bind both inputs to one snapshot.
 */
export function correlateGherkinOutlineTrace(input: {
  readonly outlines: readonly GherkinScenarioOutline[];
  readonly linkedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.outlines) ||
    !Array.isArray(input.linkedTargets) ||
    input.outlines.length > LIMIT ||
    input.linkedTargets.length > LIMIT ||
    typeof input.inventoryComplete !== 'boolean'
  )
    throw new Error('Invalid gherkin outline trace input');

  const counter = { rawReferences: 0 };
  let examplesCount = 0;
  let rowCount = 0;
  let expandedReferenceCount = 0;

  const rows: GherkinOutlineTraceRowLocation[] = [];

  for (const outline of input.outlines) {
    if (
      !outline ||
      typeof outline !== 'object' ||
      !pathValid(outline.path) ||
      !validLine(outline.line) ||
      !text(outline.name, 256) ||
      !Array.isArray(outline.examples)
    )
      throw new Error('Invalid gherkin outline trace input');

    examplesCount += outline.examples.length;
    if (examplesCount > LIMIT) throw new Error('Invalid gherkin outline trace input');

    const outlineRefs = collectUniqueReferences(outline.references, counter);

    for (const block of outline.examples) {
      if (
        !block ||
        typeof block !== 'object' ||
        !validLine(block.line) ||
        (block.name !== undefined && (typeof block.name !== 'string' || block.name.length > 256)) ||
        !Array.isArray(block.rows)
      )
        throw new Error('Invalid gherkin outline trace input');

      const blockRefs = collectUniqueReferences(block.references, counter);

      // Empty Examples blocks are valid and emit no rows or leaked references.
      if (block.rows.length === 0) continue;

      rowCount += block.rows.length;
      if (rowCount > LIMIT) throw new Error('Invalid gherkin outline trace input');

      const combinedMap = new Map<string, RequirementTraceReference>(outlineRefs);
      for (const [key, ref] of blockRefs) combinedMap.set(key, ref);

      const references = [...combinedMap].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);

      expandedReferenceCount += references.length * block.rows.length;
      if (expandedReferenceCount > LIMIT) throw new Error('Invalid gherkin outline trace input');

      for (const row of block.rows) {
        if (!row || typeof row !== 'object' || !validLine(row.line))
          throw new Error('Invalid gherkin outline trace input');

        rows.push({
          path: outline.path,
          outlineLine: outline.line,
          examplesLine: block.line,
          rowLine: row.line,
          scenario: outline.name,
          ...(!block.name ? {} : { examplesName: block.name }),
          references,
        });
      }
    }
  }

  rows.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      a.examplesLine - b.examplesLine ||
      a.rowLine - b.rowLine ||
      compare(a.scenario, b.scenario) ||
      compare(a.examplesName ?? '', b.examplesName ?? ''),
  );

  const scenarios: RequirementTraceScenario[] = rows.map((row) => ({
    path: row.path,
    line: row.rowLine,
    name: row.scenario,
    references: row.references,
  }));

  const correlation = correlateRequirementTraceLinks({
    scenarios,
    linkedTargets: input.linkedTargets,
    inventoryComplete: input.inventoryComplete,
  });

  return {
    version: GHERKIN_OUTLINE_TRACE_VERSION,
    rows,
    resolved: correlation.resolved,
    ambiguous: correlation.ambiguous,
    missing: correlation.missing,
  };
}
