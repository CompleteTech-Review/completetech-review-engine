import {
  evaluateSpecTraceParameterizedInvariant,
  type SpecTraceParameterizedCase,
  type SpecTraceParameterizedReport,
} from './spectrace-parameterized-invariants.js';
import type { NormalizedJunit, TestStatus } from './junit.js';
import type { SpecTraceCiFinding, SpecTraceCiScope } from './spectrace-ci.js';

const MAX_ATTEMPT_REPORTS = 1_000;
const MAX_ATTEMPT_TEST_CASES = 100_000;
const MAX_SELECTED_REPORTS = 100;
const SHA = /^[0-9a-f]{40}$/u;

const validText = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= maximum &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });

const validId = (value: unknown): value is string => validText(value, 256);

export interface SpecTraceExpectedFinalAttempt {
  readonly runId: string;
  readonly caseId: string;
  readonly attemptId: string;
  readonly headSha: string;
}

export interface SpecTraceParameterizedAttemptReport extends SpecTraceParameterizedReport {
  readonly runId: string;
  readonly caseId: string;
  readonly attemptId: string;
}

export interface SpecTraceParameterizedAttemptSelectionInput {
  readonly scope: SpecTraceCiScope;
  readonly roster: readonly SpecTraceParameterizedCase[];
  readonly expectedFinalAttempts: readonly SpecTraceExpectedFinalAttempt[];
  readonly attempts: readonly SpecTraceParameterizedAttemptReport[];
}

export interface SpecTraceSelectedAttemptReport extends SpecTraceParameterizedReport {
  readonly runId: string;
  readonly caseId: string;
  readonly attemptId: string;
}

const invalid = (): never => {
  throw new Error('Invalid SpecTrace parameterized attempt selection');
};

const identityKey = (classname: string | null, name: string): string =>
  JSON.stringify([classname, name]);

function validScope(scope: SpecTraceCiScope): boolean {
  return (
    !!scope &&
    validId(scope.tenantId) &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    SHA.test(scope.headSha)
  );
}

function sameScope(left: SpecTraceCiScope, right: SpecTraceCiScope): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

function validReport(report: NormalizedJunit): boolean {
  return (
    !!report &&
    report.format === 'junit-xml' &&
    report.source === 'test' &&
    report.evidenceLevel === 'test_reproduced' &&
    [0, 1, 2].includes(report.tier) &&
    !!report.tool &&
    typeof report.tool.name === 'string' &&
    typeof report.tool.version === 'string' &&
    Array.isArray(report.testCases) &&
    report.testCases.length <= 20_000 &&
    report.testCases.every(
      (testCase) =>
        !!testCase &&
        (testCase.classname === null || typeof testCase.classname === 'string') &&
        typeof testCase.name === 'string' &&
        ['passed', 'failed', 'error', 'skipped'].includes(testCase.status),
    )
  );
}

function filterReport(report: NormalizedJunit, expectedIdentity: string): NormalizedJunit | null {
  const testCases = report.testCases.filter(
    (testCase) => identityKey(testCase.classname, testCase.name) === expectedIdentity,
  );
  if (testCases.length === 0) return null;
  const summary: Record<TestStatus | 'tests' | 'failingOnChangedLines', number> = {
    tests: testCases.length,
    passed: 0,
    failed: 0,
    error: 0,
    skipped: 0,
    failingOnChangedLines: 0,
  };
  for (const testCase of testCases) {
    summary[testCase.status] += 1;
    if (
      (testCase.status === 'failed' || testCase.status === 'error') &&
      testCase.change === 'changed_line'
    )
      summary.failingOnChangedLines += 1;
  }
  return { ...report, summary, testCases };
}

/** Select only caller-attested expected-final attempts; missing finals never fall back. */
export function selectSpecTraceParameterizedAttempts(
  input: SpecTraceParameterizedAttemptSelectionInput,
): readonly SpecTraceSelectedAttemptReport[] {
  if (
    !input ||
    !validScope(input.scope) ||
    !Array.isArray(input.roster) ||
    input.roster.length === 0 ||
    input.roster.length > 20_000 ||
    !Array.isArray(input.expectedFinalAttempts) ||
    input.expectedFinalAttempts.length !== input.roster.length ||
    !Array.isArray(input.attempts) ||
    input.attempts.length > MAX_ATTEMPT_REPORTS
  )
    return invalid();

  const rosterByCase = new Map<string, SpecTraceParameterizedCase>();
  const rosterByIdentity = new Set<string>();
  for (const item of input.roster) {
    if (
      !item ||
      !validId(item.caseId) ||
      !(item.classname === null || validText(item.classname, 1024)) ||
      !validText(item.name, 1024)
    )
      return invalid();
    const key = identityKey(item.classname, item.name);
    if (rosterByCase.has(item.caseId) || rosterByIdentity.has(key)) return invalid();
    rosterByCase.set(item.caseId, item);
    rosterByIdentity.add(key);
  }

  const expectedByCase = new Map<string, SpecTraceExpectedFinalAttempt>();
  for (const expected of input.expectedFinalAttempts) {
    if (
      !expected ||
      !validId(expected.runId) ||
      !validId(expected.caseId) ||
      !rosterByCase.has(expected.caseId) ||
      !validId(expected.attemptId) ||
      expected.headSha !== input.scope.headSha ||
      expectedByCase.has(expected.caseId)
    )
      return invalid();
    expectedByCase.set(expected.caseId, expected);
  }
  if (expectedByCase.size !== rosterByCase.size) return invalid();

  let totalTestCases = 0;
  const selected: SpecTraceSelectedAttemptReport[] = [];
  for (const attempt of input.attempts) {
    if (
      !attempt ||
      !validId(attempt.runId) ||
      !validId(attempt.caseId) ||
      !rosterByCase.has(attempt.caseId) ||
      !validId(attempt.attemptId) ||
      !validScope(attempt.scope) ||
      !sameScope(attempt.scope, input.scope) ||
      !validReport(attempt.report)
    )
      return invalid();
    totalTestCases += attempt.report.testCases.length;
    if (totalTestCases > MAX_ATTEMPT_TEST_CASES) return invalid();

    const expected = expectedByCase.get(attempt.caseId)!;
    if (attempt.runId !== expected.runId || attempt.attemptId !== expected.attemptId) continue;
    const rosterCase = rosterByCase.get(attempt.caseId)!;
    const report = filterReport(attempt.report, identityKey(rosterCase.classname, rosterCase.name));
    if (report) selected.push({ ...attempt, report });
  }
  if (selected.length > MAX_SELECTED_REPORTS) return invalid();
  return selected;
}

/** Select per-case final attempts, then preserve the existing SpecTrace evaluator rules. */
export function evaluateSpecTraceParameterizedInvariantAttempts<
  T extends SpecTraceCiFinding,
>(input: {
  readonly scope: SpecTraceCiScope;
  readonly invariantId: string;
  readonly finding: T;
  readonly roster: readonly SpecTraceParameterizedCase[];
  readonly expectedFinalAttempts: readonly SpecTraceExpectedFinalAttempt[];
  readonly attempts: readonly SpecTraceParameterizedAttemptReport[];
  readonly complete: boolean;
}) {
  const reports = selectSpecTraceParameterizedAttempts(input);
  return evaluateSpecTraceParameterizedInvariant({
    scope: input.scope,
    invariantId: input.invariantId,
    finding: input.finding,
    roster: input.roster,
    reports,
    complete: input.complete,
  });
}
