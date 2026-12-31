import { createHash } from 'node:crypto';

/** Compares explicit accepted-values tests on retained dbt columns without running dbt. */
export const DBT_TEST_THRESHOLD_DRIFT_VERSION = '1.0.0';

const MODEL_LIMIT = 5000;
const TEST_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const VALUE_LIMIT = 20000;
const NAME_LIMIT = 512;
const VERSION_LIMIT = 128;
const WHERE_LIMIT = 2048;

const ID_RE = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/;
const JINJA_RE = /\{\{|\{%|\{#/;

export type DbtAcceptedValueLiteral = string | number | boolean | null;

export interface DbtAcceptedValuesModel {
  readonly uniqueId: string;
  readonly version?: string | number | null;
  readonly columns?: readonly string[];
}

export interface DbtAcceptedValuesTest {
  readonly uniqueId: string;
  readonly modelId: string;
  readonly modelVersion?: string | number | null;
  readonly columnName: string;
  readonly kind: string;
  readonly severity?: string;
  readonly where?: string | null;
  readonly sourceRef?: string;
  readonly dynamic?: boolean;
  readonly values?: readonly unknown[];
}

export interface DbtAcceptedValuesManifest {
  readonly complete: boolean;
  readonly models: readonly DbtAcceptedValuesModel[];
  readonly tests: readonly DbtAcceptedValuesTest[];
}

export interface DbtTestThresholdDriftFinding {
  readonly code: 'accepted-values-widened' | 'new-accepted-values';
  readonly testId: string;
  readonly modelId: string;
  readonly modelVersion: string | null;
  readonly columnName: string;
  readonly previousValueCount: number;
  readonly currentValueCount: number;
  readonly addedCount: number;
  readonly removedCount: number;
  readonly sourceRefs: readonly string[];
  readonly evidenceLevel: 'model_inferred';
  readonly advisory: true;
}

export interface DbtRemovedAcceptedValuesTest {
  readonly testId: string;
  readonly modelId: string;
  readonly modelVersion: string | null;
  readonly columnName: string;
  readonly previousValueCount: number | null;
  readonly sourceRefs: readonly string[];
  readonly evidenceLevel: 'model_inferred';
  readonly advisory: true;
}

export interface DbtAcceptedValuesSeverityChange {
  readonly testId: string;
  readonly modelId: string;
  readonly modelVersion: string | null;
  readonly columnName: string;
  readonly previousSeverity: string;
  readonly currentSeverity: string;
  readonly sourceRefs: readonly string[];
  readonly evidenceLevel: 'model_inferred';
  readonly advisory: true;
}

export type DbtTestThresholdDriftDiagnostic =
  | {
      readonly code: 'incomplete-manifest';
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'incomplete-test';
      readonly side: 'base' | 'head';
      readonly testId: string;
      readonly modelId: string;
      readonly modelVersion: string | null;
      readonly columnName: string;
      readonly sourceRefs: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'dynamic-expression';
      readonly side: 'base' | 'head';
      readonly field: 'values' | 'where';
      readonly testId: string;
      readonly modelId: string;
      readonly modelVersion: string | null;
      readonly columnName: string;
      readonly sourceRefs: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unmatched-filter';
      readonly testId: string;
      readonly modelId: string;
      readonly modelVersion: string | null;
      readonly columnName: string;
      readonly sourceRefs: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'ambiguous-duplicate';
      readonly side: 'base' | 'head';
      readonly scope: 'model' | 'test';
      readonly modelId: string;
      readonly modelVersion: string | null;
      readonly testId?: string;
      readonly columnName?: string;
      readonly duplicateCount: number;
      readonly sourceRefs: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface DbtTestThresholdDriftResult {
  readonly validatorVersion: typeof DBT_TEST_THRESHOLD_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtTestThresholdDriftFinding[];
  readonly removedTests: readonly DbtRemovedAcceptedValuesTest[];
  readonly severityChanges: readonly DbtAcceptedValuesSeverityChange[];
  readonly diagnostics: readonly DbtTestThresholdDriftDiagnostic[];
}

interface NormalizedModel {
  readonly key: string;
  readonly uniqueId: string;
  readonly version: string | null;
  readonly columns: ReadonlySet<string> | null;
}

interface NormalizedTest {
  readonly bindingKey: string;
  readonly modelKey: string;
  readonly testId: string;
  readonly modelId: string;
  readonly modelVersion: string | null;
  readonly columnName: string;
  readonly severity: string | undefined;
  readonly where: string | null;
  readonly whereDynamic: boolean;
  readonly valuesDynamic: boolean;
  readonly valuesComplete: boolean;
  readonly valueKeys: ReadonlySet<string> | null;
  readonly sourceRef: string | undefined;
}

const invalid = () => new Error('invalid dbt test threshold drift input');

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function idOk(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    ID_RE.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function nameOk(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    value.trim().length > 0
  );
}

function sourceRefOk(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > NAME_LIMIT) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return value.split('/').every((part) => part !== '.' && part !== '..');
}

function normalizeVersion(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw invalid();
    return String(value);
  }
  if (typeof value === 'string') {
    if (value.length === 0 || value.length > VERSION_LIMIT || value.trim().length === 0)
      throw invalid();
    return value.trim();
  }
  throw invalid();
}

function normalizeWhere(value: unknown): {
  readonly normalized: string | null;
  readonly dynamic: boolean;
} {
  if (value === undefined || value === null) return { normalized: null, dynamic: false };
  if (typeof value !== 'string' || value.length > WHERE_LIMIT) throw invalid();
  const trimmed = value.trim();
  if (trimmed.length === 0) return { normalized: null, dynamic: false };
  return { normalized: trimmed, dynamic: JINJA_RE.test(trimmed) };
}

function canonicalLiteralKey(value: unknown): string {
  if (value === null) return 'null:';
  if (typeof value === 'boolean') return `boolean:${value ? 'true' : 'false'}`;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalid();
    return `number:${Object.is(value, -0) ? '0' : String(value)}`;
  }
  if (typeof value === 'string') return `string:${value}`;
  throw invalid();
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(cmp);
}

/**
 * Compare explicit accepted-values tests across two caller-supplied dbt manifests.
 * Values and dbt test IDs are not emitted; caller-supplied metadata must be safe to disclose.
 */
export function compareDbtTestThresholdDrift(input: {
  readonly base: DbtAcceptedValuesManifest;
  readonly head: DbtAcceptedValuesManifest;
}): DbtTestThresholdDriftResult {
  if (!isPlainObject(input)) throw invalid();

  let columnCount = 0;
  let valueCount = 0;

  const parseManifest = (raw: unknown) => {
    if (!isPlainObject(raw)) throw invalid();
    if (typeof raw.complete !== 'boolean') throw invalid();
    if (!Array.isArray(raw.models) || raw.models.length > MODEL_LIMIT) throw invalid();
    if (!Array.isArray(raw.tests) || raw.tests.length > TEST_LIMIT) throw invalid();

    const modelGroups = new Map<string, NormalizedModel[]>();
    for (const entry of raw.models) {
      if (!isPlainObject(entry) || !idOk(entry.uniqueId)) throw invalid();
      const version = normalizeVersion(entry.version);
      let columns: Set<string> | null = null;
      if (entry.columns !== undefined) {
        if (!Array.isArray(entry.columns)) throw invalid();
        columns = new Set();
        for (const col of entry.columns) {
          if (!nameOk(col)) throw invalid();
          if (++columnCount > COLUMN_LIMIT) throw invalid();
          columns.add(col);
        }
      }
      const key = JSON.stringify([entry.uniqueId, version]);
      const group = modelGroups.get(key) ?? [];
      group.push({ key, uniqueId: entry.uniqueId, version, columns });
      modelGroups.set(key, group);
    }

    const testGroups = new Map<string, NormalizedTest[]>();
    for (const entry of raw.tests) {
      if (!isPlainObject(entry)) throw invalid();
      if (
        !idOk(entry.uniqueId) ||
        !idOk(entry.modelId) ||
        !nameOk(entry.columnName) ||
        typeof entry.kind !== 'string' ||
        entry.kind.length === 0 ||
        entry.kind.length > NAME_LIMIT
      )
        throw invalid();
      if (entry.severity !== undefined && !nameOk(entry.severity)) throw invalid();
      if (entry.sourceRef !== undefined && !sourceRefOk(entry.sourceRef)) throw invalid();
      if (entry.dynamic !== undefined && typeof entry.dynamic !== 'boolean') throw invalid();

      const modelVersion = normalizeVersion(entry.modelVersion);
      const whereInfo = normalizeWhere(entry.where);
      if (entry.values !== undefined && !Array.isArray(entry.values)) throw invalid();

      // Only accepted_values tests participate; validate shape above for all test entries.
      if (entry.kind !== 'accepted_values') continue;

      let valuesDynamic = entry.dynamic === true;
      let valuesComplete = false;
      let valueKeys: Set<string> | null = null;

      if (entry.values !== undefined) {
        const collected = new Set<string>();
        for (const item of entry.values) {
          if (++valueCount > VALUE_LIMIT) throw invalid();
          if (item !== null && typeof item === 'object') {
            valuesDynamic = true;
            continue;
          }
          if (typeof item === 'string' && JINJA_RE.test(item)) {
            valuesDynamic = true;
            continue;
          }
          collected.add(canonicalLiteralKey(item));
        }
        if (!valuesDynamic) {
          valuesComplete = true;
          valueKeys = collected;
        }
      }

      const modelKey = JSON.stringify([entry.modelId, modelVersion]);
      const bindingKey = JSON.stringify([
        entry.modelId,
        modelVersion,
        entry.columnName,
        entry.kind,
      ]);
      const group = testGroups.get(bindingKey) ?? [];
      group.push({
        bindingKey,
        modelKey,
        testId: `dbt-test-${createHash('sha256').update(bindingKey).digest('hex')}`,
        modelId: entry.modelId,
        modelVersion,
        columnName: entry.columnName,
        severity: entry.severity as string | undefined,
        where: whereInfo.normalized,
        whereDynamic: whereInfo.dynamic,
        valuesDynamic,
        valuesComplete,
        valueKeys,
        sourceRef: entry.sourceRef as string | undefined,
      });
      testGroups.set(bindingKey, group);
    }

    return {
      complete: raw.complete,
      modelGroups,
      testGroups,
    };
  };

  const base = parseManifest(input.base);
  const head = parseManifest(input.head);

  const diagnostics: DbtTestThresholdDriftDiagnostic[] = [];
  if (!base.complete) {
    diagnostics.push({
      code: 'incomplete-manifest',
      side: 'base',
      evidenceLevel: 'model_inferred',
    });
  }
  if (!head.complete) {
    diagnostics.push({
      code: 'incomplete-manifest',
      side: 'head',
      evidenceLevel: 'model_inferred',
    });
  }
  if (!base.complete || !head.complete) {
    return {
      validatorVersion: DBT_TEST_THRESHOLD_DRIFT_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      removedTests: [],
      severityChanges: [],
      diagnostics,
    };
  }

  const ambiguousModelKeys = new Set<string>();
  for (const [side, manifest] of [
    ['base', base],
    ['head', head],
  ] as const) {
    for (const [key, group] of manifest.modelGroups) {
      if (group.length > 1) {
        ambiguousModelKeys.add(key);
        const sample = group[0]!;
        diagnostics.push({
          code: 'ambiguous-duplicate',
          side,
          scope: 'model',
          modelId: sample.uniqueId,
          modelVersion: sample.version,
          duplicateCount: group.length,
          sourceRefs: [],
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  const isRetainedColumn = (modelKey: string, columnName: string): boolean => {
    if (ambiguousModelKeys.has(modelKey)) return false;
    const baseModel = base.modelGroups.get(modelKey)?.[0];
    const headModel = head.modelGroups.get(modelKey)?.[0];
    if (!baseModel || !headModel) return false;
    if (baseModel.columns !== null && !baseModel.columns.has(columnName)) return false;
    if (headModel.columns !== null && !headModel.columns.has(columnName)) return false;
    return true;
  };

  const findings: DbtTestThresholdDriftFinding[] = [];
  const removedTests: DbtRemovedAcceptedValuesTest[] = [];
  const severityChanges: DbtAcceptedValuesSeverityChange[] = [];

  const allBindingKeys = uniqueSorted([...base.testGroups.keys(), ...head.testGroups.keys()]);

  for (const bindingKey of allBindingKeys) {
    const baseGroup = base.testGroups.get(bindingKey) ?? [];
    const headGroup = head.testGroups.get(bindingKey) ?? [];
    const sample = baseGroup[0] ?? headGroup[0]!;

    if (!isRetainedColumn(sample.modelKey, sample.columnName)) continue;

    let hasDuplicate = false;
    if (baseGroup.length > 1) {
      hasDuplicate = true;
      diagnostics.push({
        code: 'ambiguous-duplicate',
        side: 'base',
        scope: 'test',
        modelId: sample.modelId,
        modelVersion: sample.modelVersion,
        testId: sample.testId,
        columnName: sample.columnName,
        duplicateCount: baseGroup.length,
        sourceRefs: uniqueSorted(
          baseGroup.flatMap((t) => (t.sourceRef === undefined ? [] : [t.sourceRef])),
        ),
        evidenceLevel: 'model_inferred',
      });
    }
    if (headGroup.length > 1) {
      hasDuplicate = true;
      diagnostics.push({
        code: 'ambiguous-duplicate',
        side: 'head',
        scope: 'test',
        modelId: sample.modelId,
        modelVersion: sample.modelVersion,
        testId: sample.testId,
        columnName: sample.columnName,
        duplicateCount: headGroup.length,
        sourceRefs: uniqueSorted(
          headGroup.flatMap((t) => (t.sourceRef === undefined ? [] : [t.sourceRef])),
        ),
        evidenceLevel: 'model_inferred',
      });
    }
    if (hasDuplicate) continue;

    const baseTest = baseGroup[0];
    const headTest = headGroup[0];

    if (baseTest && !headTest) {
      removedTests.push({
        testId: baseTest.testId,
        modelId: baseTest.modelId,
        modelVersion: baseTest.modelVersion,
        columnName: baseTest.columnName,
        previousValueCount: baseTest.valueKeys ? baseTest.valueKeys.size : null,
        sourceRefs: baseTest.sourceRef === undefined ? [] : [baseTest.sourceRef],
        evidenceLevel: 'model_inferred',
        advisory: true,
      });
      continue;
    }

    if (!baseTest || !headTest) continue;

    const combinedRefs = uniqueSorted(
      [baseTest.sourceRef, headTest.sourceRef].filter((ref): ref is string => ref !== undefined),
    );
    let uncertain = false;

    for (const [side, record] of [
      ['base', baseTest],
      ['head', headTest],
    ] as const) {
      if (record.whereDynamic) {
        uncertain = true;
        diagnostics.push({
          code: 'dynamic-expression',
          side,
          field: 'where',
          testId: record.testId,
          modelId: record.modelId,
          modelVersion: record.modelVersion,
          columnName: record.columnName,
          sourceRefs: record.sourceRef === undefined ? [] : [record.sourceRef],
          evidenceLevel: 'model_inferred',
        });
      }
      if (record.valuesDynamic) {
        uncertain = true;
        diagnostics.push({
          code: 'dynamic-expression',
          side,
          field: 'values',
          testId: record.testId,
          modelId: record.modelId,
          modelVersion: record.modelVersion,
          columnName: record.columnName,
          sourceRefs: record.sourceRef === undefined ? [] : [record.sourceRef],
          evidenceLevel: 'model_inferred',
        });
      } else if (!record.valuesComplete) {
        uncertain = true;
        diagnostics.push({
          code: 'incomplete-test',
          side,
          testId: record.testId,
          modelId: record.modelId,
          modelVersion: record.modelVersion,
          columnName: record.columnName,
          sourceRefs: record.sourceRef === undefined ? [] : [record.sourceRef],
          evidenceLevel: 'model_inferred',
        });
      }
    }

    if (uncertain) continue;

    if (baseTest.where !== headTest.where) {
      diagnostics.push({
        code: 'unmatched-filter',
        testId: baseTest.testId,
        modelId: baseTest.modelId,
        modelVersion: baseTest.modelVersion,
        columnName: baseTest.columnName,
        sourceRefs: combinedRefs,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    if (
      baseTest.severity !== undefined &&
      headTest.severity !== undefined &&
      baseTest.severity !== headTest.severity
    ) {
      severityChanges.push({
        testId: baseTest.testId,
        modelId: baseTest.modelId,
        modelVersion: baseTest.modelVersion,
        columnName: baseTest.columnName,
        previousSeverity: baseTest.severity,
        currentSeverity: headTest.severity,
        sourceRefs: combinedRefs,
        evidenceLevel: 'model_inferred',
        advisory: true,
      });
    }

    const baseValues = baseTest.valueKeys!;
    const headValues = headTest.valueKeys!;
    let addedCount = 0;
    let removedCount = 0;
    for (const key of headValues) {
      if (!baseValues.has(key)) addedCount += 1;
    }
    for (const key of baseValues) {
      if (!headValues.has(key)) removedCount += 1;
    }

    if (addedCount > 0) {
      findings.push({
        code: headValues.size > baseValues.size ? 'accepted-values-widened' : 'new-accepted-values',
        testId: baseTest.testId,
        modelId: baseTest.modelId,
        modelVersion: baseTest.modelVersion,
        columnName: baseTest.columnName,
        previousValueCount: baseValues.size,
        currentValueCount: headValues.size,
        addedCount,
        removedCount,
        sourceRefs: combinedRefs,
        evidenceLevel: 'model_inferred',
        advisory: true,
      });
    }
  }

  findings.sort((a, b) =>
    cmp(
      JSON.stringify([a.modelId, a.modelVersion, a.columnName, a.testId, a.code]),
      JSON.stringify([b.modelId, b.modelVersion, b.columnName, b.testId, b.code]),
    ),
  );
  removedTests.sort((a, b) =>
    cmp(
      JSON.stringify([a.modelId, a.modelVersion, a.columnName, a.testId]),
      JSON.stringify([b.modelId, b.modelVersion, b.columnName, b.testId]),
    ),
  );
  severityChanges.sort((a, b) =>
    cmp(
      JSON.stringify([a.modelId, a.modelVersion, a.columnName, a.testId]),
      JSON.stringify([b.modelId, b.modelVersion, b.columnName, b.testId]),
    ),
  );
  diagnostics.sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));

  return {
    validatorVersion: DBT_TEST_THRESHOLD_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    removedTests,
    severityChanges,
    diagnostics,
  };
}
