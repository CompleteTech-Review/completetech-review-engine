export const DBT_RELATIONSHIPS_PARENT_UNIQUENESS_VERSION = '1.0.0';

export interface DbtRelationshipParentUniquenessRelationship {
  readonly unique_id: string;
  readonly attached_node: string;
  readonly column_name: string;
  readonly target_unique_id: string | null;
  readonly target_field: string | null;
  readonly enabled: boolean;
  readonly source_location: { readonly path: string; readonly line: number };
}

export interface DbtParentUniquenessTest {
  readonly unique_id: string;
  readonly model_unique_id: string;
  /** Null means the caller could not resolve the test's columns, such as a custom macro. */
  readonly columns: readonly string[] | null;
  readonly enabled: boolean;
  readonly source_location: { readonly path: string; readonly line: number };
}

export interface DbtRelationshipsParentUniquenessInventory {
  /** Complete list of model unique IDs in this inventory, including versioned IDs. */
  readonly models: readonly string[];
  readonly relationships: readonly DbtRelationshipParentUniquenessRelationship[];
  readonly uniquenessTests: readonly DbtParentUniquenessTest[];
}

export interface DbtRelationshipsParentUniquenessLoss {
  readonly parent_model_id: string;
  readonly parent_column: string;
  readonly prior_supporting_test_ids: readonly string[];
  readonly affected_relationship_test_ids: readonly string[];
  readonly affected_relationships: readonly {
    readonly relationship_test_id: string;
    readonly child_model_id: string;
    readonly child_column: string;
    readonly parent_column: string;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

export type DbtRelationshipsParentUniquenessDiagnostic =
  | {
      readonly code: 'missing-model-inventory';
      readonly side: 'before' | 'after';
      readonly model_id: string;
    }
  | {
      readonly code: 'unresolved-uniqueness-test';
      readonly side: 'before' | 'after';
      readonly test_id: string;
      readonly model_id: string;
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

/** Compares bounded caller-resolved dbt observations; it does not execute dbt or inspect data. */
export function compareDbtRelationshipsParentUniqueness(input: {
  readonly before: DbtRelationshipsParentUniquenessInventory;
  readonly after: DbtRelationshipsParentUniquenessInventory;
}): {
  readonly validatorVersion: typeof DBT_RELATIONSHIPS_PARENT_UNIQUENESS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly losses: readonly DbtRelationshipsParentUniquenessLoss[];
  readonly diagnostics: readonly DbtRelationshipsParentUniquenessDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !validInventory(input.before) ||
    !validInventory(input.after)
  )
    throw invalid();

  const diagnostics: DbtRelationshipsParentUniquenessDiagnostic[] = [];
  const afterRelationships = new Map(
    input.after.relationships.map((test) => [test.unique_id, test]),
  );
  const pairs = new Map<string, DbtRelationshipParentUniquenessRelationship[]>();

  for (const relationship of input.before.relationships) {
    const current = afterRelationships.get(relationship.unique_id);
    if (
      !relationship.enabled ||
      !current?.enabled ||
      !resolved(relationship) ||
      !resolved(current) ||
      relationship.attached_node !== current.attached_node ||
      relationship.column_name !== current.column_name ||
      relationship.target_unique_id !== current.target_unique_id ||
      relationship.target_field !== current.target_field
    )
      continue;
    const key = `${current.target_unique_id}\u0000${current.target_field}`;
    const group = pairs.get(key) ?? [];
    group.push(current);
    pairs.set(key, group);
  }

  const losses: DbtRelationshipsParentUniquenessLoss[] = [];
  for (const [key, relationships] of pairs) {
    const [parentModelId, parentColumn] = key.split('\u0000') as [string, string];
    const previousIds = input.before.models.includes(parentModelId);
    const currentIds = input.after.models.includes(parentModelId);
    if (!previousIds || !currentIds) {
      if (!previousIds)
        diagnostics.push({
          code: 'missing-model-inventory',
          side: 'before',
          model_id: parentModelId,
        });
      if (!currentIds)
        diagnostics.push({
          code: 'missing-model-inventory',
          side: 'after',
          model_id: parentModelId,
        });
      continue;
    }
    const prior = input.before.uniquenessTests.filter(
      (test) =>
        test.enabled &&
        test.model_unique_id === parentModelId &&
        test.columns?.length === 1 &&
        test.columns[0] === parentColumn,
    );
    if (prior.length === 0) continue;

    const unresolvedAfter = input.after.uniquenessTests.filter(
      (test) => test.enabled && test.model_unique_id === parentModelId && test.columns === null,
    );
    for (const test of unresolvedAfter)
      diagnostics.push({
        code: 'unresolved-uniqueness-test',
        side: 'after',
        test_id: test.unique_id,
        model_id: parentModelId,
      });
    if (unresolvedAfter.length > 0) continue;

    const current = input.after.uniquenessTests.filter(
      (test) =>
        test.enabled &&
        test.model_unique_id === parentModelId &&
        test.columns?.length === 1 &&
        test.columns[0] === parentColumn,
    );
    if (current.length > 0) continue;

    const affected = relationships.sort((a, b) => a.unique_id.localeCompare(b.unique_id));
    losses.push({
      parent_model_id: parentModelId,
      parent_column: parentColumn,
      prior_supporting_test_ids: prior.map((test) => test.unique_id).sort(),
      affected_relationship_test_ids: affected.map((test) => test.unique_id),
      affected_relationships: affected.map((test) => ({
        relationship_test_id: test.unique_id,
        child_model_id: test.attached_node,
        child_column: test.column_name,
        parent_column: parentColumn,
      })),
      evidenceLevel: 'model_inferred',
    });
  }
  losses.sort(
    (a, b) =>
      a.parent_model_id.localeCompare(b.parent_model_id) ||
      a.parent_column.localeCompare(b.parent_column),
  );
  const uniqueDiagnostics = new Map<string, DbtRelationshipsParentUniquenessDiagnostic>();
  for (const diagnostic of diagnostics)
    uniqueDiagnostics.set(JSON.stringify(diagnostic), diagnostic);
  return {
    validatorVersion: DBT_RELATIONSHIPS_PARENT_UNIQUENESS_VERSION,
    evidenceLevel: 'model_inferred',
    losses,
    diagnostics: [...uniqueDiagnostics.values()].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    ),
  };
}

function validInventory(value: unknown): value is DbtRelationshipsParentUniquenessInventory {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const inventory = value as DbtRelationshipsParentUniquenessInventory;
  return (
    Array.isArray(inventory.models) &&
    inventory.models.length <= RECORD_LIMIT &&
    inventory.models.every(idOk) &&
    new Set(inventory.models).size === inventory.models.length &&
    Array.isArray(inventory.relationships) &&
    inventory.relationships.length <= RECORD_LIMIT &&
    inventory.relationships.every(validRelationship) &&
    new Set(inventory.relationships.map((test) => test.unique_id)).size ===
      inventory.relationships.length &&
    Array.isArray(inventory.uniquenessTests) &&
    inventory.uniquenessTests.length <= RECORD_LIMIT &&
    inventory.uniquenessTests.every(validUniquenessTest) &&
    new Set(inventory.uniquenessTests.map((test) => test.unique_id)).size ===
      inventory.uniquenessTests.length
  );
}

function validRelationship(value: unknown): value is DbtRelationshipParentUniquenessRelationship {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const test = value as DbtRelationshipParentUniquenessRelationship;
  return (
    idOk(test.unique_id) &&
    idOk(test.attached_node) &&
    typeof test.column_name === 'string' &&
    FIELD.test(test.column_name) &&
    (test.target_unique_id === null || idOk(test.target_unique_id)) &&
    (test.target_field === null ||
      (typeof test.target_field === 'string' && FIELD.test(test.target_field))) &&
    typeof test.enabled === 'boolean' &&
    validLocation(test.source_location)
  );
}

function validUniquenessTest(value: unknown): value is DbtParentUniquenessTest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const test = value as DbtParentUniquenessTest;
  return (
    idOk(test.unique_id) &&
    idOk(test.model_unique_id) &&
    typeof test.enabled === 'boolean' &&
    validLocation(test.source_location) &&
    (test.columns === null ||
      (Array.isArray(test.columns) &&
        test.columns.length > 0 &&
        test.columns.every((column) => typeof column === 'string' && FIELD.test(column))))
  );
}

function validLocation(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const location = value as { path?: unknown; line?: unknown };
  return (
    typeof location.path === 'string' &&
    location.path.length > 0 &&
    location.path.length <= 512 &&
    PATH.test(location.path) &&
    Number.isSafeInteger(location.line) &&
    (location.line as number) > 0
  );
}

function resolved(
  test: DbtRelationshipParentUniquenessRelationship,
): test is DbtRelationshipParentUniquenessRelationship & {
  target_unique_id: string;
  target_field: string;
} {
  return test.target_unique_id !== null && test.target_field !== null;
}

function invalid(): Error {
  return new Error('invalid dbt relationships parent uniqueness input');
}
