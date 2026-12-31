export const DBT_RELATIONSHIP_TEST_RETARGET_VERSION = '1.0.0';

export interface DbtRelationshipTestObservation {
  readonly unique_id: string;
  readonly attached_node: string;
  readonly column_name: string;
  readonly target_unique_id: string | null;
  readonly target_field: string | null;
  readonly enabled: boolean;
  readonly source_location: { readonly path: string; readonly line: number };
}

export interface DbtRelationshipTestCorrespondence {
  readonly before_test_id: string;
  readonly after_test_id: string;
}

export interface DbtRelationshipTestRetarget {
  readonly before_test_id: string;
  readonly after_test_id: string;
  readonly attached_node: string;
  readonly child_column: string;
  readonly previous: DbtRelationshipReference;
  readonly current: DbtRelationshipReference;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtRelationshipReference {
  readonly target_unique_id: string;
  readonly target_field: string;
  readonly source_location: { readonly path: string; readonly line: number };
}

export type DbtRelationshipTestRetargetDiagnostic =
  | {
      readonly code: 'unresolved-reference';
      readonly side: 'before' | 'after';
      readonly test_id: string;
    }
  | {
      readonly code: 'ambiguous-correspondence';
      readonly attached_node: string;
      readonly child_column: string;
    };

const RECORD_LIMIT = 5000;
const ID = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/;
const FIELD = /^[A-Za-z_][A-Za-z0-9_$]*$/;
const PATH = /^[A-Za-z0-9_@./-]+$/;
const idOk = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  ID.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');

/** Compares bounded, caller-resolved manifest observations. It does not execute dbt or SQL. */
export function compareDbtRelationshipTestRetarget(input: {
  readonly before: { readonly tests: readonly DbtRelationshipTestObservation[] };
  readonly after: { readonly tests: readonly DbtRelationshipTestObservation[] };
  readonly correspondence: readonly DbtRelationshipTestCorrespondence[];
}): {
  readonly validatorVersion: typeof DBT_RELATIONSHIP_TEST_RETARGET_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly changes: readonly DbtRelationshipTestRetarget[];
  readonly diagnostics: readonly DbtRelationshipTestRetargetDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !validManifest(input.before) ||
    !validManifest(input.after) ||
    !Array.isArray(input.correspondence) ||
    input.correspondence.length > RECORD_LIMIT
  )
    throw invalid();

  const before = new Map(input.before.tests.map((item) => [item.unique_id, item]));
  const after = new Map(input.after.tests.map((item) => [item.unique_id, item]));
  const usedBefore = new Set<string>();
  const usedAfter = new Set<string>();
  const diagnostics: DbtRelationshipTestRetargetDiagnostic[] = [];
  const changes: DbtRelationshipTestRetarget[] = [];
  for (const pair of input.correspondence) {
    if (
      !pair ||
      typeof pair !== 'object' ||
      Array.isArray(pair) ||
      !idOk(pair.before_test_id) ||
      !idOk(pair.after_test_id) ||
      usedBefore.has(pair.before_test_id) ||
      usedAfter.has(pair.after_test_id)
    )
      throw invalid();
    usedBefore.add(pair.before_test_id);
    usedAfter.add(pair.after_test_id);
    const previous = before.get(pair.before_test_id);
    const current = after.get(pair.after_test_id);
    if (!previous || !current) throw invalid();
    if (!previous.enabled || !current.enabled) continue;
    if (
      previous.attached_node !== current.attached_node ||
      previous.column_name !== current.column_name
    )
      throw invalid();
    if (!resolved(previous)) {
      diagnostics.push({
        code: 'unresolved-reference',
        side: 'before',
        test_id: previous.unique_id,
      });
    }
    if (!resolved(current)) {
      diagnostics.push({ code: 'unresolved-reference', side: 'after', test_id: current.unique_id });
    }
    if (!resolved(previous) || !resolved(current)) continue;
    if (
      previous.target_unique_id === current.target_unique_id &&
      previous.target_field === current.target_field
    )
      continue;
    changes.push({
      before_test_id: previous.unique_id,
      after_test_id: current.unique_id,
      attached_node: previous.attached_node,
      child_column: previous.column_name,
      previous: reference(previous),
      current: reference(current),
      evidenceLevel: 'model_inferred',
    });
  }

  const groups = new Map<
    string,
    { attached_node: string; column_name: string; before: string[]; after: string[] }
  >();
  const addGroups = (
    records: Map<string, DbtRelationshipTestObservation>,
    side: 'before' | 'after',
    used: Set<string>,
  ) => {
    for (const test of records.values()) {
      if (!test.enabled || used.has(test.unique_id) || !resolved(test)) continue;
      const key = `${test.attached_node}\u0000${test.column_name}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          attached_node: test.attached_node,
          column_name: test.column_name,
          before: [],
          after: [],
        };
        groups.set(key, group);
      }
      group[side].push(test.unique_id);
    }
  };
  addGroups(before, 'before', usedBefore);
  addGroups(after, 'after', usedAfter);
  for (const group of groups.values()) {
    if (group.before.length > 1 || group.after.length > 1)
      diagnostics.push({
        code: 'ambiguous-correspondence',
        attached_node: group.attached_node,
        child_column: group.column_name,
      });
  }

  const diagnosticMap = new Map<string, DbtRelationshipTestRetargetDiagnostic>();
  for (const diagnostic of diagnostics) diagnosticMap.set(JSON.stringify(diagnostic), diagnostic);
  changes.sort(
    (a, b) =>
      a.before_test_id.localeCompare(b.before_test_id) ||
      a.after_test_id.localeCompare(b.after_test_id),
  );
  return {
    validatorVersion: DBT_RELATIONSHIP_TEST_RETARGET_VERSION,
    evidenceLevel: 'model_inferred',
    changes,
    diagnostics: [...diagnosticMap.values()].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    ),
  };
}

function validManifest(
  value: unknown,
): value is { readonly tests: readonly DbtRelationshipTestObservation[] } {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as { tests?: unknown }).tests) &&
    (value as { tests: unknown[] }).tests.length <= RECORD_LIMIT &&
    (value as { tests: unknown[] }).tests.every(validObservation) &&
    new Set(
      (value as { tests: DbtRelationshipTestObservation[] }).tests.map((test) => test.unique_id),
    ).size === (value as { tests: DbtRelationshipTestObservation[] }).tests.length
  );
}

function validObservation(value: unknown): value is DbtRelationshipTestObservation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const test = value as DbtRelationshipTestObservation;
  return (
    idOk(test.unique_id) &&
    idOk(test.attached_node) &&
    typeof test.column_name === 'string' &&
    FIELD.test(test.column_name) &&
    typeof test.enabled === 'boolean' &&
    (test.target_unique_id === null || idOk(test.target_unique_id)) &&
    (test.target_field === null ||
      (typeof test.target_field === 'string' && FIELD.test(test.target_field))) &&
    !!test.source_location &&
    typeof test.source_location === 'object' &&
    !Array.isArray(test.source_location) &&
    typeof test.source_location.path === 'string' &&
    test.source_location.path.length <= 512 &&
    PATH.test(test.source_location.path) &&
    Number.isSafeInteger(test.source_location.line) &&
    test.source_location.line > 0
  );
}

function resolved(test: DbtRelationshipTestObservation): test is DbtRelationshipTestObservation & {
  readonly target_unique_id: string;
  readonly target_field: string;
} {
  return test.target_unique_id !== null && test.target_field !== null;
}

function reference(
  test: DbtRelationshipTestObservation & {
    readonly target_unique_id: string;
    readonly target_field: string;
  },
): DbtRelationshipReference {
  return {
    target_unique_id: test.target_unique_id,
    target_field: test.target_field,
    source_location: test.source_location,
  };
}

function invalid(): Error {
  return new Error('invalid dbt relationship test retarget input');
}
