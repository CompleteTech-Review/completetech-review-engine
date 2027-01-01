import type { RequirementTraceReference } from './requirement-trace-links.js';

/** Static comparison of explicit preconditions on caller-expanded Gherkin rows. */
export const GHERKIN_CONTRADICTORY_PRECONDITIONS_VERSION = '1.0.0';
const LIMIT = 10_000;
const MAX_LINE = 1_000_000;
const INVALID_INPUT = 'Invalid Gherkin contradictory preconditions input';
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
const validLine = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= MAX_LINE;
const validPath = (v: unknown): v is string =>
  validText(v, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const validReference = (v: unknown): v is RequirementTraceReference =>
  !!v &&
  typeof v === 'object' &&
  ((v as RequirementTraceReference).kind === 'issue' ||
    (v as RequirementTraceReference).kind === 'project_requirement') &&
  validText((v as RequirementTraceReference).identifier, 256) &&
  /^[A-Za-z0-9][A-Za-z0-9_.:/#-]*$/.test((v as RequirementTraceReference).identifier) &&
  (v as RequirementTraceReference).identifier.includes('/');

export type GherkinPreconditionScope = 'feature_background' | 'rule_background' | 'scenario';
export interface GherkinPreconditionAssignment {
  readonly fact: string;
  readonly value: string;
  readonly scope: GherkinPreconditionScope;
  readonly line: number;
  readonly references: readonly RequirementTraceReference[];
}
export interface GherkinPreconditionRow {
  /** Stable caller-provided identity for the expanded scenario or Examples row. */
  readonly id: string;
  readonly line: number;
  readonly name: string;
  /** Explicit substitutions for placeholders such as `<account>` in facts/values. */
  readonly substitutions: Readonly<Record<string, string>>;
  readonly assignments: readonly GherkinPreconditionAssignment[];
  readonly references: readonly RequirementTraceReference[];
}
export interface GherkinPreconditionSnapshot {
  readonly rows: readonly GherkinPreconditionRow[];
  readonly complete: boolean;
}

interface ExpandedAssignment extends GherkinPreconditionAssignment {
  readonly fact: string;
  readonly value: string;
}
interface ExpandedRow extends GherkinPreconditionRow {
  readonly path: string;
  readonly assignments: readonly ExpandedAssignment[];
}

function substitute(
  value: string,
  substitutions: Readonly<Record<string, string>>,
): string | undefined {
  let missing = false;
  const result = value.replace(/<([^<>]+)>/g, (_match, key: string) => {
    const replacement = substitutions[key];
    if (replacement === undefined) {
      missing = true;
      return '';
    }
    return replacement;
  });
  return missing || result.length === 0 ? undefined : result;
}

function validateSnapshot(
  snapshot: GherkinPreconditionSnapshot,
  path: string,
): Map<string, ExpandedRow> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.rows) ||
    snapshot.rows.length > LIMIT ||
    typeof snapshot.complete !== 'boolean'
  )
    throw new Error(INVALID_INPUT);
  const rows = new Map<string, ExpandedRow>();
  let count = 0;
  for (const row of snapshot.rows) {
    if (
      !row ||
      !validText(row.id, 256) ||
      !validLine(row.line) ||
      !validText(row.name, 256) ||
      !Array.isArray(row.assignments) ||
      !Array.isArray(row.references) ||
      row.references.some((reference: unknown) => !validReference(reference)) ||
      !row.substitutions ||
      typeof row.substitutions !== 'object' ||
      Array.isArray(row.substitutions)
    )
      throw new Error(INVALID_INPUT);
    const key = JSON.stringify([path, row.id]);
    if (rows.has(key)) throw new Error(INVALID_INPUT);
    const substitutions: Record<string, string> = {};
    for (const [name, value] of Object.entries(row.substitutions)) {
      if (!validText(name, 128) || typeof value !== 'string' || value.length > 256)
        throw new Error(INVALID_INPUT);
      substitutions[name] = value;
    }
    const assignments: ExpandedAssignment[] = [];
    count += row.assignments.length + row.references.length;
    if (count > LIMIT) throw new Error(INVALID_INPUT);
    for (const assignment of row.assignments) {
      if (
        !assignment ||
        !validText(assignment.fact, 256) ||
        !validText(assignment.value, 256) ||
        !['feature_background', 'rule_background', 'scenario'].includes(assignment.scope) ||
        !validLine(assignment.line) ||
        !Array.isArray(assignment.references) ||
        assignment.references.some((reference: unknown) => !validReference(reference))
      )
        throw new Error(INVALID_INPUT);
      count += assignment.references.length;
      if (count > LIMIT) throw new Error(INVALID_INPUT);
      const fact = substitute(assignment.fact, substitutions);
      const value = substitute(assignment.value, substitutions);
      if (fact === undefined || value === undefined) continue;
      assignments.push({ ...assignment, fact, value });
    }
    rows.set(key, { ...row, path, assignments });
  }
  return rows;
}

function conflictKey(
  row: ExpandedRow,
  inherited: ExpandedAssignment,
  declared: ExpandedAssignment,
): string {
  return JSON.stringify([
    row.path,
    row.id,
    inherited.scope,
    inherited.line,
    inherited.fact,
    inherited.value,
    declared.line,
    declared.fact,
    declared.value,
  ]);
}

/**
 * Finds newly contradictory, explicit single-valued facts on corresponding expanded rows.
 * Input parsing, outline expansion, substitutions, requirement authorization and revision
 * binding are caller responsibilities. Ordered transitions and unknown semantics are omitted.
 */
export function analyzeGherkinContradictoryPreconditions(input: {
  readonly path: string;
  readonly before: GherkinPreconditionSnapshot;
  readonly after: GherkinPreconditionSnapshot;
  readonly correspondenceComplete: boolean;
}) {
  if (!input || !validPath(input.path) || typeof input.correspondenceComplete !== 'boolean')
    throw new Error(INVALID_INPUT);
  const before = validateSnapshot(input.before, input.path);
  const after = validateSnapshot(input.after, input.path);
  if (!input.before.complete || !input.after.complete || !input.correspondenceComplete) {
    return {
      version: GHERKIN_CONTRADICTORY_PRECONDITIONS_VERSION,
      status: 'inconclusive' as const,
      reason: 'incomplete_input' as const,
      conflicts: [],
    };
  }
  const priorKeys = new Set<string>();
  for (const row of before.values()) {
    for (const inherited of row.assignments.filter((a) => a.scope !== 'scenario')) {
      for (const declared of row.assignments.filter(
        (a) => a.scope === 'scenario' && a.fact === inherited.fact && a.value !== inherited.value,
      ))
        priorKeys.add(conflictKey(row, inherited, declared));
    }
  }
  const conflicts = [] as {
    path: string;
    rowId: string;
    line: number;
    name: string;
    fact: string;
    inherited: {
      scope: 'feature_background' | 'rule_background';
      value: string;
      line: number;
      references: readonly RequirementTraceReference[];
    };
    declared: { value: string; line: number; references: readonly RequirementTraceReference[] };
    references: readonly RequirementTraceReference[];
  }[];
  for (const row of after.values()) {
    for (const inherited of row.assignments.filter((a) => a.scope !== 'scenario')) {
      for (const declared of row.assignments.filter(
        (a) => a.scope === 'scenario' && a.fact === inherited.fact && a.value !== inherited.value,
      )) {
        if (priorKeys.has(conflictKey(row, inherited, declared))) continue;
        const references = new Map<string, RequirementTraceReference>();
        for (const reference of [
          ...row.references,
          ...inherited.references,
          ...declared.references,
        ])
          references.set(JSON.stringify([reference.kind, reference.identifier]), reference);
        conflicts.push({
          path: row.path,
          rowId: row.id,
          line: row.line,
          name: row.name,
          fact: inherited.fact,
          inherited: {
            scope: inherited.scope as 'feature_background' | 'rule_background',
            value: inherited.value,
            line: inherited.line,
            references: inherited.references,
          },
          declared: { value: declared.value, line: declared.line, references: declared.references },
          references: [...references].sort(([a], [b]) => compare(a, b)).map(([, value]) => value),
        });
      }
    }
  }
  conflicts.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.line - b.line ||
      compare(a.rowId, b.rowId) ||
      compare(a.fact, b.fact) ||
      a.inherited.line - b.inherited.line ||
      a.declared.line - b.declared.line,
  );
  return {
    version: GHERKIN_CONTRADICTORY_PRECONDITIONS_VERSION,
    status: 'complete' as const,
    conflicts,
  };
}
