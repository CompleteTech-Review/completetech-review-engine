import { indexChangedLines, matchChange, type ChangedFile } from './changed-lines.js';
import {
  projectRadonComplexity,
  type RadonComplexityInput,
  type RadonComplexityObservation,
} from './radon-complexity-evidence.js';

export const RADON_THRESHOLD_CROSSINGS_VERSION = '1.0.0';
const ASSOCIATION_LIMIT = 100_000;

export interface RadonFunctionReference {
  readonly path: string;
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface RadonFunctionAssociation {
  readonly before: RadonFunctionReference;
  readonly after: RadonFunctionReference;
}

export interface RadonThresholdComparisonInput {
  readonly before: RadonComplexityInput;
  readonly after: RadonComplexityInput;
  /** Explicit one-to-one links between exact decoded function locations. */
  readonly associations: readonly RadonFunctionAssociation[];
}

export interface RadonComparedFunction extends RadonFunctionReference {
  readonly complexity: number;
  readonly change: ReturnType<typeof matchChange>;
}

export interface RadonFunctionComparison {
  readonly before: RadonComparedFunction;
  readonly after: RadonComparedFunction;
  readonly classification: 'newly_excessive' | 'persistent' | 'recovered' | 'within_threshold';
  readonly threshold: number;
}

export interface RadonUnmatchedFunction extends RadonFunctionReference {
  readonly complexity: number;
  readonly side: 'before' | 'after';
}

export interface RadonThresholdComparison {
  readonly validatorVersion: typeof RADON_THRESHOLD_CROSSINGS_VERSION;
  readonly status: 'comparable' | 'incompatible';
  readonly tool: { readonly name: 'radon'; readonly version: string } | null;
  readonly threshold: number | null;
  readonly comparisons: readonly RadonFunctionComparison[];
  readonly unmatched: {
    readonly before: readonly RadonUnmatchedFunction[];
    readonly after: readonly RadonUnmatchedFunction[];
  };
  readonly unmeasured: { readonly before: readonly string[]; readonly after: readonly string[] };
  readonly summary: string;
}

function referenceKey(reference: RadonFunctionReference): string {
  return JSON.stringify([
    reference.path,
    reference.name,
    reference.line,
    reference.column,
    reference.endLine,
    reference.endColumn,
  ]);
}

function compareReferences(left: RadonFunctionReference, right: RadonFunctionReference): number {
  return (
    left.path.localeCompare(right.path) ||
    left.line - right.line ||
    left.column - right.column ||
    left.endLine - right.endLine ||
    left.endColumn - right.endColumn ||
    left.name.localeCompare(right.name)
  );
}

function reference(path: string, observation: RadonComplexityObservation): RadonFunctionReference {
  return {
    path,
    name: observation.name,
    line: observation.line,
    column: observation.column,
    endLine: observation.endLine,
    endColumn: observation.endColumn,
  };
}

function inventory(input: RadonComplexityInput): {
  readonly functions: Map<
    string,
    { readonly reference: RadonFunctionReference; readonly complexity: number }
  >;
  readonly unmeasured: string[];
} {
  const projected = projectRadonComplexity(input);
  const reports = new Map(input.reports.map((report) => [report.path, report]));
  const functions = new Map<
    string,
    { readonly reference: RadonFunctionReference; readonly complexity: number }
  >();
  const unmeasured = projected.parsingErrors.map(({ path }) => path);
  for (const path of projected.measuredFiles) {
    const report = reports.get(path)!;
    if (report.status !== 'measured') continue;
    for (const observation of report.observations) {
      const ref = reference(path, observation);
      const key = referenceKey(ref);
      if (functions.has(key)) throw new Error('invalid Radon threshold comparison');
      functions.set(key, { reference: ref, complexity: observation.complexity });
    }
  }
  return { functions, unmeasured };
}

function changedClassification(changedFiles: readonly ChangedFile[], ref: RadonFunctionReference) {
  const changed = indexChangedLines(changedFiles);
  return changed
    .get(ref.path)
    ?.some((range) => range.start <= ref.endLine && range.end >= ref.line) === true
    ? 'changed_line'
    : matchChange(changed, ref.path, ref.line);
}

/** Compares bounded decoded Radon inventories without running tools or inferring function identity. */
export function compareRadonThresholdCrossings(
  input: RadonThresholdComparisonInput,
): RadonThresholdComparison {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.associations) ||
    input.associations.length > ASSOCIATION_LIMIT
  )
    throw new Error('invalid Radon threshold comparison');

  const before = inventory(input.before);
  const after = inventory(input.after);
  const compatible =
    input.before.radonVersion === input.after.radonVersion &&
    input.before.threshold === input.after.threshold;
  const linkedBefore = new Set<string>();
  const linkedAfter = new Set<string>();
  const comparisons: RadonFunctionComparison[] = [];
  if (compatible) {
    for (const association of input.associations) {
      if (!association || typeof association !== 'object' || Array.isArray(association))
        throw new Error('invalid Radon threshold comparison');
      const beforeKey = referenceKey(association.before);
      const afterKey = referenceKey(association.after);
      const left = before.functions.get(beforeKey);
      const right = after.functions.get(afterKey);
      if (!left || !right || linkedBefore.has(beforeKey) || linkedAfter.has(afterKey))
        throw new Error('invalid Radon threshold comparison');
      linkedBefore.add(beforeKey);
      linkedAfter.add(afterKey);
      const threshold = input.before.threshold;
      const classification =
        left.complexity <= threshold && right.complexity > threshold
          ? 'newly_excessive'
          : left.complexity > threshold && right.complexity > threshold
            ? 'persistent'
            : left.complexity > threshold && right.complexity <= threshold
              ? 'recovered'
              : 'within_threshold';
      comparisons.push(
        Object.freeze({
          before: Object.freeze({
            ...left.reference,
            complexity: left.complexity,
            change: changedClassification(input.before.changedFiles, left.reference),
          }),
          after: Object.freeze({
            ...right.reference,
            complexity: right.complexity,
            change: changedClassification(input.after.changedFiles, right.reference),
          }),
          classification,
          threshold,
        }),
      );
    }
  }
  comparisons.sort((a, b) => compareReferences(a.after, b.after));
  const unmatched = (side: 'before' | 'after') => {
    const source = side === 'before' ? before.functions : after.functions;
    const linked = side === 'before' ? linkedBefore : linkedAfter;
    return Object.freeze(
      [...source.entries()]
        .filter(([key]) => !linked.has(key))
        .sort(([, a], [, b]) => compareReferences(a.reference, b.reference))
        .map(([, value]) =>
          Object.freeze({ ...value.reference, complexity: value.complexity, side }),
        ),
    );
  };
  const unmatchedBefore = unmatched('before');
  const unmatchedAfter = unmatched('after');
  const unmeasuredBefore = Object.freeze([...before.unmeasured].sort());
  const unmeasuredAfter = Object.freeze([...after.unmeasured].sort());
  return Object.freeze({
    validatorVersion: RADON_THRESHOLD_CROSSINGS_VERSION,
    status: compatible ? 'comparable' : 'incompatible',
    tool: compatible ? Object.freeze({ name: 'radon', version: input.before.radonVersion }) : null,
    threshold: compatible ? input.before.threshold : null,
    comparisons: Object.freeze(comparisons),
    unmatched: Object.freeze({ before: unmatchedBefore, after: unmatchedAfter }),
    unmeasured: Object.freeze({ before: unmeasuredBefore, after: unmeasuredAfter }),
    summary: compatible
      ? `Radon comparison: ${comparisons.filter((item) => item.classification === 'newly_excessive').length} newly excessive, ${comparisons.filter((item) => item.classification === 'persistent').length} persistent, ${comparisons.filter((item) => item.classification === 'recovered').length} recovered; complexity is evidence for review.`
      : 'Radon comparison unavailable because pinned tool versions or thresholds differ.',
  });
}
