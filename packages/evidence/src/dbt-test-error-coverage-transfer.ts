import type { DbtTestSeverity, DbtTestSeverityRecord } from './dbt-test-severity-delta.js';

/** Detects columns where an error-level dbt test moves away while a warning-level check remains. */
export const DBT_TEST_ERROR_COVERAGE_TRANSFER_VERSION = '1.0.0';

const TEST_LIMIT = 5000;
const ID_LIMIT = 512;
const ID_RE = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/;

export interface DbtTestErrorCoverageRecord extends DbtTestSeverityRecord {
  /** Caller-resolved test kind (e.g. not_null, unique, accepted_values, relationships, custom). */
  readonly testKind: string;
}

export interface DbtTestErrorCoverageInventory {
  readonly complete: boolean;
  readonly tests: readonly DbtTestErrorCoverageRecord[];
}

export interface DbtTestErrorCoverageTransfer {
  readonly modelId: string;
  readonly columnName: string;
  readonly testKind: string;
  readonly lostErrorTestIds: readonly string[];
  readonly remainingWarnTestIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export type DbtTestErrorCoverageUncertain =
  | {
      readonly reason: 'incomplete-base-inventory' | 'incomplete-head-inventory';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly reason: 'unresolved-configuration';
      readonly testId: string;
      readonly modelId: string;
      readonly columnName: string;
      readonly testKind: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly reason: 'missing-failure-condition-identity';
      readonly testId: string;
      readonly modelId: string;
      readonly columnName: string;
      readonly testKind: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly reason: 'failure-condition-mismatch';
      readonly modelId: string;
      readonly columnName: string;
      readonly testKind: string;
      readonly baseTestIds: readonly string[];
      readonly headTestIds: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

interface NormalizedCoverageRecord {
  readonly uniqueId: string;
  readonly attachedResourceId: string;
  readonly columnName?: string;
  readonly testKind: string;
  readonly configState: 'resolved' | 'unresolved';
  readonly severity?: DbtTestSeverity;
  readonly failureConditionDigest?: string;
}

interface CoverageGroup {
  readonly modelId: string;
  readonly columnName: string;
  readonly testKind: string;
  readonly base: NormalizedCoverageRecord[];
  readonly head: NormalizedCoverageRecord[];
}

const invalid = (detail?: string) =>
  new Error(
    detail
      ? `invalid dbt test error coverage inventory: ${detail}`
      : 'invalid dbt test error coverage inventory',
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

function normalizeSeverity(value: unknown): DbtTestSeverity {
  if (typeof value !== 'string') throw invalid('missing or non-string severity');
  const normalized = value.trim().toLowerCase();
  if (normalized === 'error' || normalized === 'warn') return normalized;
  throw invalid('unsupported severity');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function indexInventory(inventory: unknown): Map<string, NormalizedCoverageRecord> {
  if (!isPlainObject(inventory)) throw invalid('expected inventory object');
  const complete = inventory['complete'];
  const tests = inventory['tests'];
  if (typeof complete !== 'boolean' || !Array.isArray(tests)) {
    throw invalid('expected boolean complete and tests array');
  }
  if (tests.length > TEST_LIMIT) {
    throw invalid('test limit exceeded');
  }

  const index = new Map<string, NormalizedCoverageRecord>();
  for (const record of tests) {
    if (!isPlainObject(record)) throw invalid('malformed test record');
    const uniqueId = record['uniqueId'];
    const attachedResourceId = record['attachedResourceId'];
    const columnName = record['columnName'];
    const testKind = record['testKind'];
    const configState = record['configState'];
    const severity = record['severity'];
    const failureConditionDigest = record['failureConditionDigest'];

    if (!isValidId(uniqueId)) throw invalid('invalid uniqueId');
    if (!isValidId(attachedResourceId)) throw invalid('invalid attachedResourceId');
    if (columnName !== undefined && !isValidId(columnName)) {
      throw invalid('invalid columnName');
    }
    if (!isValidId(testKind)) throw invalid('invalid testKind');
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
        testKind,
        configState,
        ...(failureConditionDigest !== undefined ? { failureConditionDigest } : {}),
      });
      continue;
    }

    index.set(uniqueId, {
      uniqueId,
      attachedResourceId,
      ...(columnName !== undefined ? { columnName } : {}),
      testKind,
      configState,
      severity: normalizeSeverity(severity),
      ...(failureConditionDigest !== undefined ? { failureConditionDigest } : {}),
    });
  }

  return index;
}

function groupKey(modelId: string, columnName: string, testKind: string): string {
  return JSON.stringify([modelId, columnName, testKind]);
}

function isCustomWithoutIdentity(record: NormalizedCoverageRecord): boolean {
  return record.testKind.toLowerCase() === 'custom' && record.failureConditionDigest === undefined;
}

/**
 * Compares bounded normalized dbt data-test inventories grouped by attached resource,
 * exact column name, and caller-resolved test kind to detect columns that lose their
 * last error-level witness while retaining a warning-level check of the same kind.
 *
 * Does not parse or execute SQL, run dbt tests, infer CI flags, or set enforcement policy.
 */
export function compareDbtTestErrorCoverageTransfer(input: {
  readonly base: DbtTestErrorCoverageInventory;
  readonly head: DbtTestErrorCoverageInventory;
}): {
  readonly validatorVersion: typeof DBT_TEST_ERROR_COVERAGE_TRANSFER_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly transfers: readonly DbtTestErrorCoverageTransfer[];
  readonly uncertain: readonly DbtTestErrorCoverageUncertain[];
} {
  if (!isPlainObject(input)) throw invalid();
  const baseIndex = indexInventory(input.base);
  const headIndex = indexInventory(input.head);

  if (!input.base.complete) {
    return {
      validatorVersion: DBT_TEST_ERROR_COVERAGE_TRANSFER_VERSION,
      evidenceLevel: 'model_inferred',
      transfers: [],
      uncertain: [{ reason: 'incomplete-base-inventory', evidenceLevel: 'model_inferred' }],
    };
  }
  if (!input.head.complete) {
    return {
      validatorVersion: DBT_TEST_ERROR_COVERAGE_TRANSFER_VERSION,
      evidenceLevel: 'model_inferred',
      transfers: [],
      uncertain: [{ reason: 'incomplete-head-inventory', evidenceLevel: 'model_inferred' }],
    };
  }

  const groups = new Map<string, CoverageGroup>();
  const ensureGroup = (modelId: string, columnName: string, testKind: string): CoverageGroup => {
    const key = groupKey(modelId, columnName, testKind);
    let group = groups.get(key);
    if (!group) {
      group = { modelId, columnName, testKind, base: [], head: [] };
      groups.set(key, group);
    }
    return group;
  };

  for (const record of baseIndex.values()) {
    if (record.columnName === undefined) continue;
    ensureGroup(record.attachedResourceId, record.columnName, record.testKind).base.push(record);
  }
  for (const record of headIndex.values()) {
    if (record.columnName === undefined) continue;
    ensureGroup(record.attachedResourceId, record.columnName, record.testKind).head.push(record);
  }

  const transfers: DbtTestErrorCoverageTransfer[] = [];
  const uncertain: DbtTestErrorCoverageUncertain[] = [];

  for (const group of groups.values()) {
    let groupUncertain = false;

    for (const [side, records] of [
      ['base', group.base],
      ['head', group.head],
    ] as const) {
      for (const record of records) {
        if (record.configState === 'unresolved') {
          groupUncertain = true;
          uncertain.push({
            reason: 'unresolved-configuration',
            testId: record.uniqueId,
            modelId: group.modelId,
            columnName: group.columnName,
            testKind: group.testKind,
            side,
            evidenceLevel: 'model_inferred',
          });
        }
        if (isCustomWithoutIdentity(record)) {
          groupUncertain = true;
          uncertain.push({
            reason: 'missing-failure-condition-identity',
            testId: record.uniqueId,
            modelId: group.modelId,
            columnName: group.columnName,
            testKind: group.testKind,
            side,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }

    if (groupUncertain) continue;

    const baseErrors = group.base.filter((r) => r.severity === 'error');
    if (baseErrors.length === 0) continue;

    const headErrors = group.head.filter((r) => r.severity === 'error');
    const headWarns = group.head.filter((r) => r.severity === 'warn');

    if (headErrors.length > 0) {
      const baseDigests = new Set(baseErrors.map((r) => r.failureConditionDigest));
      const headDigests = new Set(headErrors.map((r) => r.failureConditionDigest));
      const hasAnyDigest =
        [...baseDigests].some((d) => d !== undefined) ||
        [...headDigests].some((d) => d !== undefined);
      if (hasAnyDigest) {
        const hasEquivalent = [...baseDigests].some((d) => headDigests.has(d));
        if (!hasEquivalent) {
          uncertain.push({
            reason: 'failure-condition-mismatch',
            modelId: group.modelId,
            columnName: group.columnName,
            testKind: group.testKind,
            baseTestIds: baseErrors.map((r) => r.uniqueId).sort(compareText),
            headTestIds: headErrors.map((r) => r.uniqueId).sort(compareText),
            evidenceLevel: 'model_inferred',
          });
        }
      }
      continue;
    }

    if (headWarns.length === 0) continue;

    transfers.push({
      modelId: group.modelId,
      columnName: group.columnName,
      testKind: group.testKind,
      lostErrorTestIds: baseErrors.map((r) => r.uniqueId).sort(compareText),
      remainingWarnTestIds: headWarns.map((r) => r.uniqueId).sort(compareText),
      evidenceLevel: 'model_inferred',
    });
  }

  transfers.sort(
    (a, b) =>
      compareText(a.modelId, b.modelId) ||
      compareText(a.columnName, b.columnName) ||
      compareText(a.testKind, b.testKind),
  );

  uncertain.sort((a, b) => {
    const byReason = compareText(a.reason, b.reason);
    if (byReason !== 0) return byReason;
    const aModel = 'modelId' in a ? a.modelId : '';
    const bModel = 'modelId' in b ? b.modelId : '';
    const byModel = compareText(aModel, bModel);
    if (byModel !== 0) return byModel;
    const aCol = 'columnName' in a ? a.columnName : '';
    const bCol = 'columnName' in b ? b.columnName : '';
    const byCol = compareText(aCol, bCol);
    if (byCol !== 0) return byCol;
    const aKind = 'testKind' in a ? a.testKind : '';
    const bKind = 'testKind' in b ? b.testKind : '';
    const byKind = compareText(aKind, bKind);
    if (byKind !== 0) return byKind;
    const aSide = 'side' in a ? a.side : '';
    const bSide = 'side' in b ? b.side : '';
    const bySide = compareText(aSide, bSide);
    if (bySide !== 0) return bySide;
    const aTest = 'testId' in a ? a.testId : '';
    const bTest = 'testId' in b ? b.testId : '';
    return compareText(aTest, bTest);
  });

  return {
    validatorVersion: DBT_TEST_ERROR_COVERAGE_TRANSFER_VERSION,
    evidenceLevel: 'model_inferred',
    transfers,
    uncertain,
  };
}
