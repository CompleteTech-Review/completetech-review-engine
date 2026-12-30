/** Detects retained dbt data tests downgraded from error to warning across caller-supplied inventories. */
export const DBT_TEST_SEVERITY_DELTA_VERSION = '1.0.0';

const TEST_LIMIT = 5000;
const ID_LIMIT = 512;
const ID_RE = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/;

export type DbtTestSeverity = 'error' | 'warn';

export interface DbtTestSeverityRecord {
  /** Stable dbt test unique_id (no raw SQL or whitespace). */
  readonly uniqueId: string;
  /** Stable attached resource identifier (e.g. model.pkg.orders). */
  readonly attachedResourceId: string;
  /** Optional exact column name when the test is attached to a column. */
  readonly columnName?: string | undefined;
  /** Explicitly resolved severity state. */
  readonly configState: 'resolved' | 'unresolved';
  /** Caller-resolved severity name when configState is resolved; must be undefined when unresolved. */
  readonly severity?: string | undefined;
  /** Optional opaque normalized digest of custom failure conditions (no raw SQL). */
  readonly failureConditionDigest?: string | undefined;
}

export interface DbtTestSeverityInventory {
  readonly complete: boolean;
  readonly tests: readonly DbtTestSeverityRecord[];
}

export interface DbtTestSeverityDowngrade {
  readonly testId: string;
  readonly modelId: string;
  readonly columnName?: string;
  readonly baseSeverity: 'error';
  readonly headSeverity: 'warn';
  readonly evidenceLevel: 'model_inferred';
}

export type DbtTestSeverityUncomparable =
  | {
      readonly reason: 'incomplete-base-inventory' | 'incomplete-head-inventory';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly testId: string;
      readonly modelId: string;
      readonly headModelId: string;
      readonly columnName?: string;
      readonly headColumnName?: string;
      readonly reason: 'attachment-changed';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly testId: string;
      readonly modelId: string;
      readonly columnName?: string;
      readonly side: 'base' | 'head';
      readonly reason: 'unresolved-configuration';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly testId: string;
      readonly modelId: string;
      readonly columnName?: string;
      readonly baseSeverity: DbtTestSeverity;
      readonly headSeverity: DbtTestSeverity;
      readonly reason: 'failure-condition-changed';
      readonly evidenceLevel: 'model_inferred';
    };

interface NormalizedTestRecord {
  readonly uniqueId: string;
  readonly attachedResourceId: string;
  readonly columnName?: string;
  readonly configState: 'resolved' | 'unresolved';
  readonly severity?: DbtTestSeverity;
  readonly failureConditionDigest?: string;
}

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt test severity inventory: ${detail}`
      : 'invalid dbt test severity inventory',
  );

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    ID_RE.test(value) &&
    value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

function isValidColumnName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    ID_RE.test(value) &&
    value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

function normalizeSeverity(value: unknown): DbtTestSeverity {
  if (typeof value !== 'string') throw invalid('missing or non-string severity');
  const normalized = value.trim().toLowerCase();
  if (normalized === 'error' || normalized === 'warn') return normalized;
  throw invalid('unsupported severity');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function indexInventory(inventory: unknown): Map<string, NormalizedTestRecord> {
  if (!isPlainObject(inventory)) throw invalid('expected inventory object');
  const complete = inventory['complete'];
  const tests = inventory['tests'];
  if (typeof complete !== 'boolean' || !Array.isArray(tests)) {
    throw invalid('expected boolean complete and tests array');
  }
  if (tests.length > TEST_LIMIT) {
    throw invalid('test limit exceeded');
  }

  const index = new Map<string, NormalizedTestRecord>();
  for (const record of tests) {
    if (!isPlainObject(record)) throw invalid('malformed test record');
    const uniqueId = record['uniqueId'];
    const attachedResourceId = record['attachedResourceId'];
    const columnName = record['columnName'];
    const configState = record['configState'];
    const severity = record['severity'];
    const failureConditionDigest = record['failureConditionDigest'];

    if (!isValidId(uniqueId)) throw invalid('invalid uniqueId');
    if (!isValidId(attachedResourceId)) throw invalid('invalid attachedResourceId');
    if (columnName !== undefined && !isValidColumnName(columnName)) {
      throw invalid('invalid columnName');
    }
    if (failureConditionDigest !== undefined && !isValidId(failureConditionDigest)) {
      throw invalid('invalid failureConditionDigest');
    }
    if (index.has(uniqueId)) {
      throw new Error(`duplicate dbt test uniqueId: ${uniqueId}`);
    }
    if (configState !== 'resolved' && configState !== 'unresolved') {
      throw invalid('invalid configState');
    }

    if (configState === 'unresolved') {
      if (severity !== undefined) {
        throw invalid('unresolved configuration must omit severity');
      }
      index.set(uniqueId, {
        uniqueId,
        attachedResourceId,
        ...(columnName !== undefined ? { columnName } : {}),
        configState,
        ...(failureConditionDigest !== undefined ? { failureConditionDigest } : {}),
      });
      continue;
    }

    index.set(uniqueId, {
      uniqueId,
      attachedResourceId,
      ...(columnName !== undefined ? { columnName } : {}),
      configState,
      severity: normalizeSeverity(severity),
      ...(failureConditionDigest !== undefined ? { failureConditionDigest } : {}),
    });
  }

  return index;
}

/**
 * Compares bounded normalized dbt data-test inventories to find retained tests downgraded
 * from error to warn. Does not execute tests, parse SQL, infer CI flags, or alter lineage.
 */
export function compareDbtTestSeverityDelta(input: {
  readonly base: DbtTestSeverityInventory;
  readonly head: DbtTestSeverityInventory;
}): {
  readonly validatorVersion: typeof DBT_TEST_SEVERITY_DELTA_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly downgrades: readonly DbtTestSeverityDowngrade[];
  readonly uncomparable: readonly DbtTestSeverityUncomparable[];
} {
  if (!isPlainObject(input)) throw invalid();
  const baseIndex = indexInventory(input.base);
  const headIndex = indexInventory(input.head);

  if (!input.base.complete) {
    return {
      validatorVersion: DBT_TEST_SEVERITY_DELTA_VERSION,
      evidenceLevel: 'model_inferred',
      downgrades: [],
      uncomparable: [{ reason: 'incomplete-base-inventory', evidenceLevel: 'model_inferred' }],
    };
  }
  if (!input.head.complete) {
    return {
      validatorVersion: DBT_TEST_SEVERITY_DELTA_VERSION,
      evidenceLevel: 'model_inferred',
      downgrades: [],
      uncomparable: [{ reason: 'incomplete-head-inventory', evidenceLevel: 'model_inferred' }],
    };
  }

  const downgrades: DbtTestSeverityDowngrade[] = [];
  const uncomparable: DbtTestSeverityUncomparable[] = [];

  for (const [testId, before] of baseIndex) {
    const after = headIndex.get(testId);
    if (!after) continue;

    if (
      before.attachedResourceId !== after.attachedResourceId ||
      before.columnName !== after.columnName
    ) {
      uncomparable.push({
        reason: 'attachment-changed',
        testId,
        modelId: before.attachedResourceId,
        headModelId: after.attachedResourceId,
        ...(before.columnName !== undefined ? { columnName: before.columnName } : {}),
        ...(after.columnName !== undefined ? { headColumnName: after.columnName } : {}),
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    if (before.configState === 'unresolved' || after.configState === 'unresolved') {
      if (before.configState === 'unresolved') {
        uncomparable.push({
          reason: 'unresolved-configuration',
          testId,
          modelId: before.attachedResourceId,
          ...(before.columnName !== undefined ? { columnName: before.columnName } : {}),
          side: 'base',
          evidenceLevel: 'model_inferred',
        });
      }
      if (after.configState === 'unresolved') {
        uncomparable.push({
          reason: 'unresolved-configuration',
          testId,
          modelId: after.attachedResourceId,
          ...(after.columnName !== undefined ? { columnName: after.columnName } : {}),
          side: 'head',
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }

    if (before.failureConditionDigest !== after.failureConditionDigest) {
      uncomparable.push({
        reason: 'failure-condition-changed',
        testId,
        modelId: before.attachedResourceId,
        ...(before.columnName !== undefined ? { columnName: before.columnName } : {}),
        baseSeverity: before.severity!,
        headSeverity: after.severity!,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    if (before.severity === 'error' && after.severity === 'warn') {
      downgrades.push({
        testId,
        modelId: before.attachedResourceId,
        ...(before.columnName !== undefined ? { columnName: before.columnName } : {}),
        baseSeverity: 'error',
        headSeverity: 'warn',
        evidenceLevel: 'model_inferred',
      });
    }
  }

  downgrades.sort(
    (a, b) =>
      compareText(a.testId, b.testId) ||
      compareText(a.modelId, b.modelId) ||
      compareText(a.columnName ?? '', b.columnName ?? ''),
  );

  uncomparable.sort((a, b) => {
    const byReason = compareText(a.reason, b.reason);
    if (byReason !== 0) return byReason;
    const aTest = 'testId' in a ? a.testId : '';
    const bTest = 'testId' in b ? b.testId : '';
    const byTest = compareText(aTest, bTest);
    if (byTest !== 0) return byTest;
    const aModel = 'modelId' in a ? a.modelId : '';
    const bModel = 'modelId' in b ? b.modelId : '';
    const byModel = compareText(aModel, bModel);
    if (byModel !== 0) return byModel;
    const aSide = 'side' in a ? a.side : '';
    const bSide = 'side' in b ? b.side : '';
    return compareText(aSide, bSide);
  });

  return {
    validatorVersion: DBT_TEST_SEVERITY_DELTA_VERSION,
    evidenceLevel: 'model_inferred',
    downgrades,
    uncomparable,
  };
}
