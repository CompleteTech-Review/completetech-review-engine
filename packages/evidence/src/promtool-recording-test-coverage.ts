/** Projects explicitly resolved normalized promtool recording-rule test observations offline. */
export const PROMTOOL_RECORDING_TEST_COVERAGE_VERSION = '1.0.0';

const MAX_RULES = 10_000;
const MAX_FILES = 5_000;
const MAX_CASES = 20_000;
const MAX_TEXT = 1_024;

export interface ChangedPrometheusRecordingRule {
  readonly file: string;
  readonly group: string;
  readonly recordedSeries: string;
}

export type ChangedPrometheusRecordingRules =
  | {
      readonly status: 'complete';
      readonly revision: string;
      readonly rules: readonly ChangedPrometheusRecordingRule[];
    }
  | { readonly status: 'unavailable' };

export type PromtoolRecordingTestCase =
  | {
      readonly id: string;
      readonly resolution: 'resolved';
      readonly rule: ChangedPrometheusRecordingRule;
      readonly outcome: 'passed' | 'failed';
      readonly expectation: 'sample' | 'empty';
    }
  | {
      readonly id: string;
      readonly resolution: 'ambiguous';
      readonly candidates: readonly ChangedPrometheusRecordingRule[];
    }
  | { readonly id: string; readonly resolution: 'unresolved' };

export type PromtoolRecordingTestInventory =
  | {
      readonly status: 'available';
      readonly revision: string;
      readonly inventoryComplete: boolean;
      readonly ruleFiles: readonly string[];
      readonly cases: readonly PromtoolRecordingTestCase[];
    }
  | { readonly status: 'unavailable' };

export interface PromtoolRecordingRuleCoverage {
  readonly file: string;
  readonly group: string;
  readonly recordedSeries: string;
  readonly passingSamples: readonly string[];
  readonly passingEmpty: readonly string[];
  readonly failedCases: readonly string[];
  readonly ambiguousCases: readonly string[];
  readonly status:
    'sample_covered' | 'empty_only' | 'failed' | 'ambiguous' | 'missing' | 'unavailable';
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid promtool recording test coverage input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const safeText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
function safePath(value: unknown): value is string {
  return (
    safeText(value) &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function identity(file: string, group: string, recordedSeries: string): string {
  return JSON.stringify([file, group, recordedSeries]);
}
function validRule(value: unknown): value is ChangedPrometheusRecordingRule {
  return (
    record(value) && safePath(value.file) && safeText(value.group) && safeText(value.recordedSeries)
  );
}

/** Reports exact-reference test observations; it never infers coverage from PromQL text or command success. */
export function comparePromtoolRecordingTestCoverage(input: {
  readonly changed: ChangedPrometheusRecordingRules;
  readonly tests: PromtoolRecordingTestInventory;
}) {
  if (!record(input) || !record(input.changed) || !record(input.tests)) return invalid();
  const { changed, tests } = input;
  if (changed.status === 'unavailable') {
    if (Object.keys(changed).some((key) => key !== 'status')) return invalid();
    return {
      validatorVersion: PROMTOOL_RECORDING_TEST_COVERAGE_VERSION,
      evidenceCeiling: 'static_tool' as const,
      status: 'unavailable' as const,
      inventoryComplete: false,
      rules: [] as const,
    };
  }
  if (
    changed.status !== 'complete' ||
    !safeText(changed.revision) ||
    !Array.isArray(changed.rules) ||
    changed.rules.length > MAX_RULES
  )
    return invalid();
  const rules: ChangedPrometheusRecordingRule[] = [];
  const ruleIds = new Set<string>();
  for (const candidate of changed.rules) {
    if (!validRule(candidate)) return invalid();
    const key = identity(candidate.file, candidate.group, candidate.recordedSeries);
    if (ruleIds.has(key)) return invalid();
    ruleIds.add(key);
    rules.push({
      file: candidate.file,
      group: candidate.group,
      recordedSeries: candidate.recordedSeries,
    });
  }
  if (tests.status === 'unavailable') {
    if (Object.keys(tests).some((key) => key !== 'status')) return invalid();
    return {
      validatorVersion: PROMTOOL_RECORDING_TEST_COVERAGE_VERSION,
      evidenceCeiling: 'static_tool' as const,
      status: 'unavailable' as const,
      inventoryComplete: false,
      rules: rules.map((rule) => ({
        ...rule,
        passingSamples: [],
        passingEmpty: [],
        failedCases: [],
        ambiguousCases: [],
        status: 'unavailable' as const,
      })),
    };
  }
  if (
    tests.status !== 'available' ||
    !safeText(tests.revision) ||
    typeof tests.inventoryComplete !== 'boolean' ||
    !Array.isArray(tests.ruleFiles) ||
    tests.ruleFiles.length > MAX_FILES ||
    !Array.isArray(tests.cases) ||
    tests.cases.length > MAX_CASES
  )
    return invalid();
  const files = new Set<string>();
  for (const file of tests.ruleFiles) {
    if (!safePath(file) || files.has(file)) return invalid();
    files.add(file);
  }
  const ids = new Set<string>();
  const cases: PromtoolRecordingTestCase[] = [];
  for (const candidate of tests.cases) {
    if (!record(candidate) || !safeText(candidate.id) || ids.has(candidate.id)) return invalid();
    ids.add(candidate.id);
    if (candidate.resolution === 'resolved') {
      if (
        !validRule(candidate.rule) ||
        (candidate.outcome !== 'passed' && candidate.outcome !== 'failed') ||
        (candidate.expectation !== 'sample' && candidate.expectation !== 'empty') ||
        Object.keys(candidate).some(
          (key) => !['id', 'resolution', 'rule', 'outcome', 'expectation'].includes(key),
        )
      )
        return invalid();
      cases.push({
        id: candidate.id,
        resolution: 'resolved',
        rule: {
          file: candidate.rule.file,
          group: candidate.rule.group,
          recordedSeries: candidate.rule.recordedSeries,
        },
        outcome: candidate.outcome,
        expectation: candidate.expectation,
      });
    } else if (candidate.resolution === 'ambiguous') {
      if (
        !Array.isArray(candidate.candidates) ||
        candidate.candidates.length < 2 ||
        candidate.candidates.length > MAX_RULES ||
        Object.keys(candidate).some((key) => !['id', 'resolution', 'candidates'].includes(key))
      )
        return invalid();
      const candidateIds = new Set<string>();
      const candidates: ChangedPrometheusRecordingRule[] = [];
      for (const rule of candidate.candidates) {
        if (!validRule(rule)) return invalid();
        const key = identity(rule.file, rule.group, rule.recordedSeries);
        if (candidateIds.has(key)) return invalid();
        candidateIds.add(key);
        candidates.push({
          file: rule.file,
          group: rule.group,
          recordedSeries: rule.recordedSeries,
        });
      }
      cases.push({ id: candidate.id, resolution: 'ambiguous', candidates });
    } else if (candidate.resolution === 'unresolved') {
      if (Object.keys(candidate).some((key) => !['id', 'resolution'].includes(key)))
        return invalid();
      cases.push({ id: candidate.id, resolution: 'unresolved' });
    } else return invalid();
  }
  const matchingRevision = changed.revision === tests.revision;
  const rows = rules.map((rule): PromtoolRecordingRuleCoverage => {
    const unavailable = !matchingRevision || !files.has(rule.file);
    const key = identity(rule.file, rule.group, rule.recordedSeries);
    const passingSamples: string[] = [];
    const passingEmpty: string[] = [];
    const failedCases: string[] = [];
    const ambiguousCases: string[] = [];
    if (!unavailable)
      for (const item of cases) {
        if (
          item.resolution === 'resolved' &&
          identity(item.rule.file, item.rule.group, item.rule.recordedSeries) === key
        ) {
          if (item.outcome === 'failed') failedCases.push(item.id);
          else if (item.expectation === 'sample') passingSamples.push(item.id);
          else passingEmpty.push(item.id);
        } else if (
          item.resolution === 'ambiguous' &&
          item.candidates.some(
            (candidate) =>
              identity(candidate.file, candidate.group, candidate.recordedSeries) === key,
          )
        ) {
          ambiguousCases.push(item.id);
        }
      }
    for (const list of [passingSamples, passingEmpty, failedCases, ambiguousCases])
      list.sort(compare);
    const status = unavailable
      ? 'unavailable'
      : passingSamples.length
        ? 'sample_covered'
        : passingEmpty.length
          ? 'empty_only'
          : failedCases.length
            ? 'failed'
            : ambiguousCases.length
              ? 'ambiguous'
              : 'missing';
    return { ...rule, passingSamples, passingEmpty, failedCases, ambiguousCases, status };
  });
  return {
    validatorVersion: PROMTOOL_RECORDING_TEST_COVERAGE_VERSION,
    evidenceCeiling: 'static_tool' as const,
    status:
      matchingRevision &&
      tests.inventoryComplete &&
      rows.every((row) => row.status !== 'unavailable')
        ? ('complete' as const)
        : matchingRevision
          ? ('incomplete' as const)
          : ('unavailable' as const),
    inventoryComplete: tests.inventoryComplete,
    rules: rows,
  };
}
