import {
  analyzeGherkinConflictingExampleOutcomes,
  type GherkinConflictingExampleOutline,
} from './gherkin-conflicting-example-outcomes.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceReference,
} from './requirement-trace-links.js';

export const GHERKIN_EXPECTED_VALUE_DRIFT_VERSION = '1.0.0';

export interface GherkinExpectedValueOutline extends GherkinConflictingExampleOutline {
  /** Stable across revisions, including renames and moves. */
  readonly id: string;
}

export interface GherkinExpectedValueDriftRevision {
  readonly outlines: readonly GherkinExpectedValueOutline[];
  readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
  readonly inventoryComplete: boolean;
}

interface RowLocation {
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly rowLine: number;
}

export interface GherkinExpectedValueDrift {
  readonly outlineId: string;
  readonly target: AuthorizedRequirementTraceTarget;
  readonly beforeRows: readonly RowLocation[];
  readonly afterRows: readonly RowLocation[];
  readonly evidenceLevel: 'model_inferred';
}

interface Outcome {
  readonly outlineId: string;
  readonly target: AuthorizedRequirementTraceTarget;
  readonly expected: string;
  readonly rows: RowLocation[];
}

const LIMIT = 10000;
const MAX_WORK = 50000;
const INVALID_INPUT = 'Invalid gherkin expected value drift input';
const locationKey = (path: string, line: number) => JSON.stringify([path, line]);
const refKey = (ref: RequirementTraceReference) => JSON.stringify([ref.kind, ref.identifier]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function size(items: readonly unknown[]): number {
  if (!Array.isArray(items) || items.length > LIMIT) throw new Error(INVALID_INPUT);
  return items.length;
}

// Bound products before the shared analyzer expands placeholders, gaps and row references.
function checkBounds(revision: GherkinExpectedValueDriftRevision) {
  size(revision.outlines);
  size(revision.authorizedTargets);
  const candidates = new Map<string, number>();
  for (const target of revision.authorizedTargets) {
    const key = refKey(target);
    candidates.set(key, (candidates.get(key) ?? 0) + 1);
  }
  const candidateCount = (refs: readonly RequirementTraceReference[]) =>
    refs.reduce((sum, ref) => sum + (candidates.get(refKey(ref)) ?? 0), 0);

  const ids = new Set<string>();
  const locations = new Set<string>();
  let budget = MAX_WORK;
  for (const outline of revision.outlines) {
    const key = locationKey(outline.path, outline.line);
    if (
      typeof outline.id !== 'string' ||
      outline.id.length > 256 ||
      !outline.id.trim() ||
      ids.has(outline.id) ||
      locations.has(key)
    )
      throw new Error(INVALID_INPUT);
    ids.add(outline.id);
    locations.add(key);

    const columns = size(outline.inputColumns) + size(outline.expectedColumns);
    const refs = size(outline.references);
    budget -= columns + refs + size(outline.steps) + size(outline.examples);
    let placeholders = 0;
    for (const step of outline.steps) placeholders += size(step.placeholders);
    budget -= placeholders;
    const outlineCandidates = candidateCount(outline.references);
    const blocks = new Set<number>();
    for (const block of outline.examples) {
      if (blocks.has(block.line)) throw new Error(INVALID_INPUT);
      blocks.add(block.line);
      const width = size(block.headers);
      const rows = size(block.rows);
      const references = refs + size(block.references ?? []);
      budget -= rows * (outlineCandidates + candidateCount(block.references ?? []));
      budget -= columns + (1 + references) * (1 + placeholders + width + rows);
      if (budget < 0) throw new Error(INVALID_INPUT);
      for (const row of block.rows) budget -= size(row.cells) * (1 + references);
    }
    if (budget < 0) throw new Error(INVALID_INPUT);
  }
}

function indexRevision(revision: GherkinExpectedValueDriftRevision) {
  checkBounds(revision);
  const analysis = analyzeGherkinConflictingExampleOutcomes(revision);
  const targets = new Map<string, AuthorizedRequirementTraceTarget>();
  for (const { kind, identifier, source, status } of analysis.coverage.targets) {
    if (status === 'referenced') {
      targets.set(refKey({ kind, identifier }), {
        kind,
        identifier,
        ...(source === undefined ? {} : { source }),
      });
    }
  }

  // A missing classified column is either missing throughout the outline or
  // accompanied by unstable headers. In both cases no block can be compared.
  const unsupported = new Set(analysis.diagnostics.map((d) => locationKey(d.path, d.outlineLine)));
  const contradictory = new Set<string>();
  for (const conflict of analysis.conflicts) {
    for (const variant of conflict.variants) {
      for (const row of variant.rows) {
        contradictory.add(JSON.stringify([row.path, row.rowLine, refKey(conflict)]));
      }
    }
  }

  // Correlation identifies a usable row by file and source line. Require a
  // unique lookup even when two blocks have the same name or a row is invalid.
  const resolvedRows = new Set(
    analysis.correlation.resolved.map((link) => locationKey(link.path, link.line)),
  );
  const rows = new Map<
    string,
    {
      location: RowLocation;
      outlineId: string;
      schema: string;
      inputs: string;
      expected: string;
    }
  >();
  const seen = new Set<string>();
  for (const outline of revision.outlines) {
    const inputColumns = [...outline.inputColumns].sort();
    const expectedColumns = [...outline.expectedColumns].sort();
    const schema = JSON.stringify([inputColumns, expectedColumns]);
    const blocked = unsupported.has(locationKey(outline.path, outline.line));
    for (const block of outline.examples) {
      const indices = new Map(block.headers.map((header, i) => [header, i]));
      for (const row of block.rows) {
        const key = locationKey(outline.path, row.line);
        if (seen.has(key)) throw new Error(INVALID_INPUT);
        seen.add(key);
        if (blocked || !resolvedRows.has(key)) continue;
        const tuple = (columns: readonly string[]) =>
          JSON.stringify(columns.map((column) => row.cells[indices.get(column)!]));
        rows.set(key, {
          location: {
            path: outline.path,
            outlineLine: outline.line,
            examplesLine: block.line,
            rowLine: row.line,
          },
          outlineId: outline.id,
          schema,
          inputs: tuple(inputColumns),
          expected: tuple(expectedColumns),
        });
      }
    }
  }

  // Resolved links are sorted by source location and include the effective
  // outline and block references only for rows accepted by example bindings.
  const groups = new Map<string, Outcome>();
  for (const link of analysis.correlation.resolved) {
    const target = targets.get(refKey(link));
    const row = rows.get(locationKey(link.path, link.line));
    if (!target || !row || contradictory.has(JSON.stringify([link.path, link.line, refKey(link)])))
      continue;
    const key = JSON.stringify([
      row.outlineId,
      target.kind,
      target.identifier,
      target.source,
      row.schema,
      row.inputs,
    ]);
    const group = groups.get(key);
    if (group) group.rows.push(row.location);
    else
      groups.set(key, {
        outlineId: row.outlineId,
        target,
        expected: row.expected,
        rows: [row.location],
      });
  }
  return groups;
}

/** Compare static example values only. No scenario execution or assertion evaluation. */
export function analyzeGherkinExpectedValueDrift(input: {
  readonly before: GherkinExpectedValueDriftRevision;
  readonly after: GherkinExpectedValueDriftRevision;
}) {
  let before: Map<string, Outcome>;
  let after: Map<string, Outcome>;
  try {
    before = indexRevision(input.before);
    after = indexRevision(input.after);
  } catch {
    throw new Error(INVALID_INPUT);
  }
  const inventoryComplete = input.before.inventoryComplete && input.after.inventoryComplete;
  const drifts: GherkinExpectedValueDrift[] = [];
  if (inventoryComplete) {
    for (const [key, previous] of before) {
      const current = after.get(key);
      if (!current || current.expected === previous.expected) continue;
      drifts.push({
        outlineId: previous.outlineId,
        target: previous.target,
        beforeRows: previous.rows,
        afterRows: current.rows,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  drifts.sort(
    (a, b) =>
      compare(a.outlineId, b.outlineId) ||
      compare(a.target.kind, b.target.kind) ||
      compare(a.target.identifier, b.target.identifier) ||
      a.beforeRows[0]!.rowLine - b.beforeRows[0]!.rowLine,
  );
  return {
    version: GHERKIN_EXPECTED_VALUE_DRIFT_VERSION,
    drifts,
    summary: {
      inventoryComplete,
      driftCount: drifts.length,
      evidenceLevel: 'model_inferred' as const,
    },
  };
}
