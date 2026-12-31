/** Compares caller-resolved dbt source test coverage against declared retention horizons. */
export const DBT_TEST_TIME_WINDOW_VERSION = '1.0.0';

const RECORD_LIMIT = 5000;
const ASSIGNMENT_LIMIT = 20000;
const UNIT_MINUTES = { minute: 1, hour: 60, day: 1440, week: 10080 } as const;
type DurationUnit = keyof typeof UNIT_MINUTES;

export interface DbtTestTimeWindowDuration {
  readonly count: number;
  readonly unit: string;
}

export interface DbtTestTimeWindowSource {
  readonly source_id: string;
  readonly retention: DbtTestTimeWindowDuration;
}

export interface DbtTestTimeWindowCheck {
  readonly test_id: string;
  /** Stable identity for the declared check, independent of dbt test node identity. */
  readonly check_id: string;
  readonly source_ids: readonly string[];
  readonly lookback: DbtTestTimeWindowDuration;
  readonly inherited_filter: 'known' | 'unknown';
}

export interface DbtTestTimeWindowInventory {
  readonly sources: readonly DbtTestTimeWindowSource[];
  readonly tests: readonly DbtTestTimeWindowCheck[];
}

export interface DbtTestTimeWindowFinding {
  readonly code: 'retention-window-uncovered';
  readonly source_id: string;
  readonly test_id: string;
  readonly check_id: string;
  readonly newly_uncovered_minutes: number;
  readonly before_covered_minutes: number;
  readonly after_covered_minutes: number;
  readonly retention_minutes: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtTestTimeWindowDiagnostic {
  readonly code: 'unknown-inherited-filter';
  readonly source_id: string;
  readonly test_id: string;
  readonly evidenceLevel: 'model_inferred';
}

interface NormalizedSource {
  readonly retention: number;
}
interface NormalizedCheck {
  readonly testId: string;
  readonly checkId: string;
  readonly sourceIds: readonly string[];
  readonly lookback: number;
  readonly inheritedFilter: 'known' | 'unknown';
}
interface NormalizedInventory {
  readonly sources: Map<string, NormalizedSource>;
  readonly tests: readonly NormalizedCheck[];
}

function invalid(): Error {
  return new Error('invalid dbt test time window input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function durationMinutes(value: unknown): number {
  if (!isObject(value)) throw invalid();
  const count = value['count'];
  const unit = value['unit'];
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) throw invalid();
  if (typeof unit !== 'string' || !Object.hasOwn(UNIT_MINUTES, unit)) throw invalid();
  const factor = UNIT_MINUTES[unit as DurationUnit];
  if (count > Math.floor(Number.MAX_SAFE_INTEGER / factor)) throw invalid();
  return count * factor;
}

function normalize(value: unknown): NormalizedInventory {
  if (!isObject(value) || !Array.isArray(value['sources']) || !Array.isArray(value['tests']))
    throw invalid();
  const sourcesInput = value['sources'];
  const testsInput = value['tests'];
  if (sourcesInput.length > RECORD_LIMIT || testsInput.length > RECORD_LIMIT) throw invalid();
  const sources = new Map<string, NormalizedSource>();
  for (const row of sourcesInput) {
    if (!isObject(row) || !validId(row['source_id']) || sources.has(row['source_id']))
      throw invalid();
    sources.set(row['source_id'], { retention: durationMinutes(row['retention']) });
  }
  const tests: NormalizedCheck[] = [];
  const testIds = new Set<string>();
  let assignments = 0;
  for (const row of testsInput) {
    if (
      !isObject(row) ||
      !validId(row['test_id']) ||
      !validId(row['check_id']) ||
      testIds.has(row['test_id']) ||
      !Array.isArray(row['source_ids']) ||
      row['source_ids'].length === 0 ||
      row['source_ids'].some((id) => !validId(id)) ||
      new Set(row['source_ids']).size !== row['source_ids'].length ||
      (row['inherited_filter'] !== 'known' && row['inherited_filter'] !== 'unknown')
    )
      throw invalid();
    assignments += row['source_ids'].length;
    if (assignments > ASSIGNMENT_LIMIT) throw invalid();
    testIds.add(row['test_id']);
    tests.push({
      testId: row['test_id'],
      checkId: row['check_id'],
      sourceIds: row['source_ids'] as string[],
      lookback: durationMinutes(row['lookback']),
      inheritedFilter: row['inherited_filter'],
    });
  }
  const knownSources = new Set(sources.keys());
  if (tests.some((test) => test.sourceIds.some((id) => !knownSources.has(id)))) throw invalid();
  return { sources, tests };
}

/** Compares explicit assignments and caller-resolved finite windows; it does not inspect SQL. */
export function compareDbtTestTimeWindows(input: {
  readonly before: DbtTestTimeWindowInventory;
  readonly after: DbtTestTimeWindowInventory;
}): {
  readonly validatorVersion: typeof DBT_TEST_TIME_WINDOW_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtTestTimeWindowFinding[];
  readonly diagnostics: readonly DbtTestTimeWindowDiagnostic[];
} {
  if (!isObject(input)) throw invalid();
  const before = normalize(input['before']);
  const after = normalize(input['after']);
  const findings: DbtTestTimeWindowFinding[] = [];
  const diagnostics: DbtTestTimeWindowDiagnostic[] = [];

  const bySourceAndCheck = (inventory: NormalizedInventory, sourceId: string) => {
    const checks = new Map<string, NormalizedCheck[]>();
    for (const test of inventory.tests) {
      if (!test.sourceIds.includes(sourceId)) continue;
      const group = checks.get(test.checkId) ?? [];
      group.push(test);
      checks.set(test.checkId, group);
    }
    return checks;
  };

  for (const [sourceId, afterSource] of [...after.sources].sort(([a], [b]) => a.localeCompare(b))) {
    const beforeSource = before.sources.get(sourceId);
    if (!beforeSource) continue;
    const oldChecks = bySourceAndCheck(before, sourceId);
    const newChecks = bySourceAndCheck(after, sourceId);
    for (const [checkId, priorTests] of [...oldChecks].sort(([a], [b]) => a.localeCompare(b))) {
      const baseline = priorTests.filter((test) => test.inheritedFilter === 'known');
      if (
        baseline.length === 0 ||
        Math.max(...baseline.map((test) => test.lookback)) < beforeSource.retention
      )
        continue;
      const currentTests = newChecks.get(checkId) ?? [];
      for (const test of currentTests.filter(
        (candidate) => candidate.inheritedFilter === 'unknown',
      )) {
        diagnostics.push({
          code: 'unknown-inherited-filter',
          source_id: sourceId,
          test_id: test.testId,
          evidenceLevel: 'model_inferred',
        });
      }
      const current = currentTests.filter((test) => test.inheritedFilter === 'known');
      const covered = current.length === 0 ? 0 : Math.max(...current.map((test) => test.lookback));
      const horizon = afterSource.retention;
      const beforeCovered = Math.min(
        beforeSource.retention,
        Math.max(...baseline.map((test) => test.lookback)),
      );
      const afterCovered = Math.min(horizon, covered);
      const newlyUncovered = Math.max(0, Math.min(beforeCovered, horizon) - afterCovered);
      if (newlyUncovered === 0 || currentTests.some((test) => test.inheritedFilter === 'unknown'))
        continue;
      const representative =
        current.slice().sort((a, b) => a.testId.localeCompare(b.testId))[0] ??
        priorTests.slice().sort((a, b) => a.testId.localeCompare(b.testId))[0]!;
      findings.push({
        code: 'retention-window-uncovered',
        source_id: sourceId,
        test_id: representative.testId,
        check_id: checkId,
        newly_uncovered_minutes: newlyUncovered,
        before_covered_minutes: beforeCovered,
        after_covered_minutes: afterCovered,
        retention_minutes: horizon,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort(
    (a, b) =>
      a.source_id.localeCompare(b.source_id) ||
      a.check_id.localeCompare(b.check_id) ||
      a.test_id.localeCompare(b.test_id),
  );
  diagnostics.sort(
    (a, b) => a.source_id.localeCompare(b.source_id) || a.test_id.localeCompare(b.test_id),
  );
  return {
    validatorVersion: DBT_TEST_TIME_WINDOW_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
