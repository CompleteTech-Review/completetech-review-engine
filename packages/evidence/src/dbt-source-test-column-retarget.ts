/** Detects retained dbt generic tests that silently retarget to another source column. */
export const DBT_SOURCE_TEST_COLUMN_RETARGET_VERSION = '1.0.0';

const SOURCE_LIMIT = 5_000;
const TEST_LIMIT = 5_000;
const CLASSIFICATION_LIMIT = 10_000;
const FINDING_LIMIT = 1_000;
const DIAGNOSTIC_LIMIT = 1_000;
const ID_LIMIT = 512;
const LABEL_LIMIT = 128;

const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/;
const NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

export interface DbtSourceEntry {
  /** Package-qualified dbt manifest unique_id: source.<package>.<source>.<table> */
  readonly unique_id: string;
  readonly package_name: string;
  readonly source_name: string;
  readonly table_name: string;
}

export interface DbtGenericTestAttachment {
  /** Retained dbt test unique_id across before and after manifests. */
  readonly unique_id: string;
  /** Caller-normalized generic test kind (e.g. "not_null", "unique"). */
  readonly test_kind: string;
  /** Explicit attached source or model unique_id; null when missing. */
  readonly attached_node: string | null;
  /** Explicit attached column name; null when missing or model-level. */
  readonly column_name: string | null;
  /** Explicit attachment scope; 'unknown' when metadata is missing. */
  readonly scope: 'source' | 'model' | 'unknown';
  readonly enabled: boolean;
}

export interface DbtSourceTestManifest {
  readonly sources: readonly DbtSourceEntry[];
  readonly tests: readonly DbtGenericTestAttachment[];
}

export interface DbtSourceColumnClassification {
  /** Exact package-qualified source unique_id matching manifest source entries. */
  readonly source_id: string;
  readonly column_name: string;
  /** Caller-supplied classification label; this helper never assigns classifications. */
  readonly classification: string;
}

export interface DbtSourceTestColumnRetargetInput {
  readonly before: DbtSourceTestManifest;
  readonly after: DbtSourceTestManifest;
  readonly classifications: readonly DbtSourceColumnClassification[];
}

export interface DbtSourceTestColumnRetargetFinding {
  readonly code: 'retargeted-column-coverage-loss';
  readonly test_id: string;
  readonly test_kind: string;
  readonly source_id: string;
  readonly previous_column: string;
  readonly new_column: string;
  readonly classification: string;
  readonly status: 'retargeted-active' | 'retargeted-disabled';
  readonly evidenceLevel: 'model_inferred';
}

export type DbtSourceTestColumnRetargetDiagnostic =
  | {
      readonly code: 'missing-attachment-metadata';
      readonly side: 'before' | 'after';
      readonly test_id: string;
    }
  | {
      readonly code: 'unresolved-source';
      readonly side: 'before' | 'after';
      readonly test_id: string;
      readonly source_id: string;
    };

export interface DbtSourceTestColumnRetargetResult {
  readonly validatorVersion: typeof DBT_SOURCE_TEST_COLUMN_RETARGET_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceTestColumnRetargetFinding[];
  readonly diagnostics: readonly DbtSourceTestColumnRetargetDiagnostic[];
  readonly truncated: boolean;
}

const invalid = (): Error => new Error('invalid dbt source test column retarget input');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isValidId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= ID_LIMIT &&
  ID_PATTERN.test(value) &&
  value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');

const isValidName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= ID_LIMIT &&
  NAME_PATTERN.test(value);

const isValidColumn = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= ID_LIMIT &&
  value.trim() === value &&
  !value.includes('\0');

const isValidLabel = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= LABEL_LIMIT &&
  value.trim() === value &&
  !value.includes('\0');

const coverageKey = (sourceId: string, columnName: string, testKind: string): string =>
  `${sourceId}\u0000${columnName}\u0000${testKind}`;

const classificationKey = (sourceId: string, columnName: string): string =>
  `${sourceId}\u0000${columnName}`;

interface IndexedManifest {
  readonly sources: ReadonlySet<string>;
  readonly tests: ReadonlyMap<string, DbtGenericTestAttachment>;
  readonly activeCoverage: ReadonlyMap<string, number>;
}

function indexManifest(
  manifest: unknown,
  side: 'before' | 'after',
  diagnostics: DbtSourceTestColumnRetargetDiagnostic[],
): IndexedManifest {
  if (
    !isRecord(manifest) ||
    !Array.isArray(manifest.sources) ||
    manifest.sources.length > SOURCE_LIMIT ||
    !Array.isArray(manifest.tests) ||
    manifest.tests.length > TEST_LIMIT
  ) {
    throw invalid();
  }

  const sources = new Set<string>();
  for (const entry of manifest.sources) {
    if (!isRecord(entry)) throw invalid();
    const { unique_id, package_name, source_name, table_name } = entry;
    if (
      !isValidName(package_name) ||
      !isValidName(source_name) ||
      !isValidName(table_name) ||
      !isValidId(unique_id)
    ) {
      throw invalid();
    }
    const expectedId = `source.${package_name}.${source_name}.${table_name}`;
    if (unique_id !== expectedId || sources.has(unique_id)) {
      throw invalid();
    }
    sources.add(unique_id);
  }

  const tests = new Map<string, DbtGenericTestAttachment>();
  const activeCoverage = new Map<string, number>();

  for (const rawTest of manifest.tests) {
    if (!isRecord(rawTest)) throw invalid();
    const { unique_id, test_kind, attached_node, column_name, scope, enabled } = rawTest;
    if (
      !isValidId(unique_id) ||
      !isValidName(test_kind) ||
      typeof enabled !== 'boolean' ||
      (scope !== 'source' && scope !== 'model' && scope !== 'unknown') ||
      (attached_node !== null && !isValidId(attached_node)) ||
      (column_name !== null && !isValidColumn(column_name)) ||
      tests.has(unique_id)
    ) {
      throw invalid();
    }

    const attachment: DbtGenericTestAttachment = {
      unique_id,
      test_kind,
      attached_node,
      column_name,
      scope,
      enabled,
    };
    tests.set(unique_id, attachment);

    if (scope === 'model') continue;

    if (scope === 'unknown' || attached_node === null || column_name === null) {
      diagnostics.push({ code: 'missing-attachment-metadata', side, test_id: unique_id });
      continue;
    }

    if (!sources.has(attached_node)) {
      diagnostics.push({
        code: 'unresolved-source',
        side,
        test_id: unique_id,
        source_id: attached_node,
      });
      continue;
    }

    if (enabled) {
      const key = coverageKey(attached_node, column_name, test_kind);
      activeCoverage.set(key, (activeCoverage.get(key) ?? 0) + 1);
    }
  }

  return { sources, tests, activeCoverage };
}

function indexClassifications(classifications: unknown): ReadonlyMap<string, string> {
  if (!Array.isArray(classifications) || classifications.length > CLASSIFICATION_LIMIT) {
    throw invalid();
  }

  const map = new Map<string, string>();
  for (const entry of classifications) {
    if (!isRecord(entry)) throw invalid();
    const { source_id, column_name, classification } = entry;
    if (
      !isValidId(source_id) ||
      !source_id.startsWith('source.') ||
      !isValidColumn(column_name) ||
      !isValidLabel(classification)
    ) {
      throw invalid();
    }
    const key = classificationKey(source_id, column_name);
    if (map.has(key)) throw invalid();
    map.set(key, classification);
  }
  return map;
}

/**
 * Compares explicit caller-supplied dbt source test attachments across before and after
 * manifests against independent per-column classifications. Does not parse SQL, execute dbt,
 * or assign privacy classifications.
 */
export function detectDbtSourceTestColumnRetarget(
  input: DbtSourceTestColumnRetargetInput,
): DbtSourceTestColumnRetargetResult {
  if (!isRecord(input)) throw invalid();

  const diagnostics: DbtSourceTestColumnRetargetDiagnostic[] = [];
  const before = indexManifest(input.before, 'before', diagnostics);
  const after = indexManifest(input.after, 'after', diagnostics);
  const classifications = indexClassifications(input.classifications);

  const findings: DbtSourceTestColumnRetargetFinding[] = [];

  for (const previous of before.tests.values()) {
    if (
      !previous.enabled ||
      previous.scope !== 'source' ||
      previous.attached_node === null ||
      previous.column_name === null ||
      !before.sources.has(previous.attached_node)
    ) {
      continue;
    }

    const classification = classifications.get(
      classificationKey(previous.attached_node, previous.column_name),
    );
    if (classification === undefined) continue;

    const current = after.tests.get(previous.unique_id);
    if (
      !current ||
      current.scope !== 'source' ||
      current.attached_node === null ||
      current.column_name === null ||
      !after.sources.has(current.attached_node)
    ) {
      continue;
    }

    if (
      current.attached_node !== previous.attached_node ||
      current.column_name === previous.column_name
    ) {
      continue;
    }

    const remainingActive =
      after.activeCoverage.get(
        coverageKey(previous.attached_node, previous.column_name, previous.test_kind),
      ) ?? 0;
    if (remainingActive > 0) continue;

    findings.push({
      code: 'retargeted-column-coverage-loss',
      test_id: previous.unique_id,
      test_kind: previous.test_kind,
      source_id: previous.attached_node,
      previous_column: previous.column_name,
      new_column: current.column_name,
      classification,
      status: current.enabled ? 'retargeted-active' : 'retargeted-disabled',
      evidenceLevel: 'model_inferred',
    });
  }

  findings.sort(
    (a, b) =>
      a.source_id.localeCompare(b.source_id) ||
      a.previous_column.localeCompare(b.previous_column) ||
      a.test_kind.localeCompare(b.test_kind) ||
      a.test_id.localeCompare(b.test_id) ||
      a.new_column.localeCompare(b.new_column),
  );

  diagnostics.sort(
    (a, b) =>
      a.code.localeCompare(b.code) ||
      a.side.localeCompare(b.side) ||
      a.test_id.localeCompare(b.test_id),
  );

  const truncated = findings.length > FINDING_LIMIT || diagnostics.length > DIAGNOSTIC_LIMIT;

  return {
    validatorVersion: DBT_SOURCE_TEST_COLUMN_RETARGET_VERSION,
    evidenceLevel: 'model_inferred',
    findings: findings.slice(0, FINDING_LIMIT),
    diagnostics: diagnostics.slice(0, DIAGNOSTIC_LIMIT),
    truncated,
  };
}
