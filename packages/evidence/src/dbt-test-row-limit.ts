import {
  projectDbtModelLineage,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_TEST_ROW_LIMIT_VERSION = '1.0.0';

const MODEL_ID_LIMIT = 5000;
const VALID_COMPARATORS = new Set<DbtTestFailureComparator>(['>', '>=', '=', '!=', '<', '<=']);

export type DbtTestFailureComparator = '>' | '>=' | '=' | '!=' | '<' | '<=';

export type DbtTestRowLimit =
  | { readonly state: 'limited'; readonly max_rows: number }
  | { readonly state: 'unlimited' }
  | { readonly state: 'unknown' };

export type DbtTestFailureCalculation =
  | {
      readonly kind: 'returned_row_count';
      readonly comparator: DbtTestFailureComparator;
      readonly threshold: number;
    }
  | { readonly kind: 'custom' }
  | { readonly kind: 'ambiguous' };

export interface DbtTestRowLimitNode extends DbtManifestNode {
  /** Caller-normalized effective row limit; omitted means unknown. */
  readonly limit?: DbtTestRowLimit;
  /** Caller-normalized explicit failure calculation; omitted is inconclusive. */
  readonly failure_calc?: DbtTestFailureCalculation;
}

export interface DbtTestRowLimitManifest {
  readonly nodes: readonly DbtTestRowLimitNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtTestRowLimitFinding {
  readonly code: 'row-limit-prevents-failure';
  readonly model_id: string;
  readonly test_id: string;
  readonly comparator: DbtTestFailureComparator;
  readonly threshold: number;
  readonly cap: number;
  readonly previous_limit: DbtTestRowLimit;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtTestRowLimitDiagnostic {
  readonly code:
    | 'unresolved-node'
    | 'cycle'
    | 'incomplete-input'
    | 'traversal-limit'
    | 'unknown-limit'
    | 'custom-failure-calculation'
    | 'ambiguous-predicate'
    | 'missing-dependency-evidence';
  readonly side: 'before' | 'after';
  readonly model_id?: string;
  readonly test_id?: string;
  readonly node_id?: string;
  readonly cycle?: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

const invalid = () => new Error('invalid dbt test row limit input');

const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const idOk = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');

const compareString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function validLimit(value: unknown): value is DbtTestRowLimit {
  if (!plain(value)) return false;
  const state = value['state'];
  if (state === 'unlimited' || state === 'unknown') return true;
  if (state === 'limited') {
    const maxRows = value['max_rows'];
    return typeof maxRows === 'number' && Number.isSafeInteger(maxRows) && maxRows >= 0;
  }
  return false;
}

function validFailureCalc(value: unknown): value is DbtTestFailureCalculation {
  if (!plain(value)) return false;
  const kind = value['kind'];
  if (kind === 'custom' || kind === 'ambiguous') return true;
  if (kind === 'returned_row_count') {
    const comparator = value['comparator'];
    const threshold = value['threshold'];
    return (
      typeof comparator === 'string' &&
      VALID_COMPARATORS.has(comparator as DbtTestFailureComparator) &&
      typeof threshold === 'number' &&
      Number.isSafeInteger(threshold) &&
      threshold >= 0
    );
  }
  return false;
}

function validManifest(value: unknown): value is DbtTestRowLimitManifest {
  if (!plain(value) || !Array.isArray(value['nodes']) || !Array.isArray(value['sources'])) {
    return false;
  }
  for (const node of value['nodes']) {
    if (!plain(node)) return false;
    if (node['limit'] !== undefined && !validLimit(node['limit'])) return false;
    if (node['failure_calc'] !== undefined && !validFailureCalc(node['failure_calc'])) {
      return false;
    }
  }
  return value['sources'].every((source) => plain(source));
}

function isFailureReachable(
  calc: Extract<DbtTestFailureCalculation, { kind: 'returned_row_count' }>,
  limit: Extract<DbtTestRowLimit, { state: 'limited' | 'unlimited' }>,
): boolean {
  const { comparator, threshold } = calc;
  if (limit.state === 'unlimited') {
    // Any non-negative integer row count r >= 0 is possible.
    if (comparator === '<') return threshold > 0;
    return true;
  }
  const cap = limit.max_rows;
  // Returned row count r is an integer in [0, cap].
  switch (comparator) {
    case '>':
      return cap > threshold;
    case '>=':
      return cap >= threshold;
    case '=':
      return threshold <= cap;
    case '!=':
      return cap > 0 || threshold !== 0;
    case '<':
      return threshold > 0;
    case '<=':
      return true;
  }
}

/**
 * Compares caller-normalized before and after dbt inventories to detect retained
 * data tests on classified models whose explicit row limit prevents reaching their
 * configured failure threshold. Does not evaluate SQL or invoke dbt.
 */
export function compareDbtTestRowLimits(input: {
  readonly before: DbtTestRowLimitManifest;
  readonly after: DbtTestRowLimitManifest;
  readonly classifiedModelIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_TEST_ROW_LIMIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtTestRowLimitFinding[];
  readonly diagnostics: readonly DbtTestRowLimitDiagnostic[];
} {
  if (
    !plain(input) ||
    !validManifest(input.before) ||
    !validManifest(input.after) ||
    !Array.isArray(input.classifiedModelIds) ||
    input.classifiedModelIds.length > MODEL_ID_LIMIT ||
    input.classifiedModelIds.some((id) => !idOk(id)) ||
    new Set(input.classifiedModelIds).size !== input.classifiedModelIds.length
  ) {
    throw invalid();
  }

  const beforeNodes = new Map(input.before.nodes.map((node) => [node.unique_id, node]));
  const afterNodes = new Map(input.after.nodes.map((node) => [node.unique_id, node]));
  const beforeSourceIds = new Set(input.before.sources.map((source) => source.unique_id));
  const afterSourceIds = new Set(input.after.sources.map((source) => source.unique_id));

  if (
    input.classifiedModelIds.some(
      (id) =>
        beforeNodes.get(id)?.resource_type !== 'model' &&
        afterNodes.get(id)?.resource_type !== 'model',
    )
  ) {
    throw invalid();
  }

  const classifiedIds = [...input.classifiedModelIds].sort(compareString);
  const diagnostics: DbtTestRowLimitDiagnostic[] = [];

  for (const [side, manifest, records] of [
    ['before', input.before, beforeNodes],
    ['after', input.after, afterNodes],
  ] as const) {
    const present = classifiedIds.filter((id) => records.get(id)?.resource_type === 'model');
    const lineage = projectDbtModelLineage({
      nodes: manifest.nodes,
      sources: manifest.sources,
      changedModelIds: present,
    });
    for (const diagnostic of lineage.diagnostics) {
      diagnostics.push({
        side,
        ...diagnostic,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  const directTests = (
    records: Map<string, DbtTestRowLimitNode>,
    sourceIds: ReadonlySet<string>,
    modelId: string,
    side: 'before' | 'after',
  ): Map<string, DbtTestRowLimitNode> => {
    const tests = new Map<string, DbtTestRowLimitNode>();
    for (const node of records.values()) {
      if (node.resource_type !== 'test') continue;
      const dependencies = node.depends_on?.nodes;
      if (dependencies === undefined) {
        diagnostics.push({
          side,
          code: 'missing-dependency-evidence',
          model_id: modelId,
          test_id: node.unique_id,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (dependencies.includes(modelId)) {
        tests.set(node.unique_id, node);
        for (const dependencyId of dependencies) {
          if (!records.has(dependencyId) && !sourceIds.has(dependencyId)) {
            diagnostics.push({
              side,
              code: 'unresolved-node',
              model_id: modelId,
              test_id: node.unique_id,
              node_id: dependencyId,
              evidenceLevel: 'model_inferred',
            });
          }
        }
      }
    }
    return tests;
  };

  const findings: DbtTestRowLimitFinding[] = [];

  for (const modelId of classifiedIds) {
    if (
      beforeNodes.get(modelId)?.resource_type !== 'model' ||
      afterNodes.get(modelId)?.resource_type !== 'model'
    ) {
      continue;
    }

    const beforeTests = directTests(beforeNodes, beforeSourceIds, modelId, 'before');
    const afterTests = directTests(afterNodes, afterSourceIds, modelId, 'after');

    const retainedIds = [...beforeTests.keys()]
      .filter((id) => afterTests.has(id))
      .sort(compareString);

    for (const testId of retainedIds) {
      const beforeTest = beforeTests.get(testId)!;
      const afterTest = afterTests.get(testId)!;

      let inconclusive = false;

      for (const [side, test] of [
        ['before', beforeTest],
        ['after', afterTest],
      ] as const) {
        if (!test.limit || test.limit.state === 'unknown') {
          diagnostics.push({
            side,
            code: 'unknown-limit',
            model_id: modelId,
            test_id: testId,
            evidenceLevel: 'model_inferred',
          });
          inconclusive = true;
        }
        if (!test.failure_calc || test.failure_calc.kind === 'custom') {
          diagnostics.push({
            side,
            code: 'custom-failure-calculation',
            model_id: modelId,
            test_id: testId,
            evidenceLevel: 'model_inferred',
          });
          inconclusive = true;
        } else if (test.failure_calc.kind === 'ambiguous') {
          diagnostics.push({
            side,
            code: 'ambiguous-predicate',
            model_id: modelId,
            test_id: testId,
            evidenceLevel: 'model_inferred',
          });
          inconclusive = true;
        }
      }

      if (inconclusive) continue;

      const beforeLimit = beforeTest.limit as Extract<
        DbtTestRowLimit,
        { state: 'limited' | 'unlimited' }
      >;
      const afterLimit = afterTest.limit as Extract<
        DbtTestRowLimit,
        { state: 'limited' | 'unlimited' }
      >;
      const beforeCalc = beforeTest.failure_calc as Extract<
        DbtTestFailureCalculation,
        { kind: 'returned_row_count' }
      >;
      const afterCalc = afterTest.failure_calc as Extract<
        DbtTestFailureCalculation,
        { kind: 'returned_row_count' }
      >;

      if (
        isFailureReachable(beforeCalc, beforeLimit) &&
        !isFailureReachable(afterCalc, afterLimit) &&
        afterLimit.state === 'limited'
      ) {
        findings.push({
          code: 'row-limit-prevents-failure',
          model_id: modelId,
          test_id: testId,
          comparator: afterCalc.comparator,
          threshold: afterCalc.threshold,
          cap: afterLimit.max_rows,
          previous_limit: beforeLimit,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  findings.sort(
    (a, b) => compareString(a.model_id, b.model_id) || compareString(a.test_id, b.test_id),
  );

  return {
    validatorVersion: DBT_TEST_ROW_LIMIT_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics: dedupeAndSortDiagnostics(diagnostics),
  };
}

function dedupeAndSortDiagnostics(
  diagnostics: readonly DbtTestRowLimitDiagnostic[],
): readonly DbtTestRowLimitDiagnostic[] {
  const unique = new Map<string, DbtTestRowLimitDiagnostic>();
  for (const diagnostic of diagnostics) {
    unique.set(JSON.stringify(diagnostic), diagnostic);
  }
  return [...unique.entries()].sort(([a], [b]) => compareString(a, b)).map(([, value]) => value);
}
