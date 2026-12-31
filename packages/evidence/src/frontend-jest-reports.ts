import {
  checkedRepositoryRoot,
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import type { NormalizedJunit, NormalizedTestCase, TestStatus } from './junit.js';
import { NormalizationError } from './sarif.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';

const MAX_FILES = 2000;
const MAX_ASSERTIONS = 20_000;
const MAX_TEXT = 4096;
const invalid = (): never => {
  throw new NormalizationError('invalid_json');
};
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
};
const array = (value: unknown, maximum: number): unknown[] => {
  if (!Array.isArray(value)) return invalid();
  if (value.length > maximum) throw new NormalizationError('size_limit');
  return value;
};
const count = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) return invalid();
  return value as number;
};
const label = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_TEXT) return invalid();
  return value;
};

export interface FrontendJestProvenance {
  readonly reportId: string;
  /** Scope independently established for the current evaluation. */
  readonly expectedScope: AnnotationScope;
  /** Scope attested by the trusted execution/reporting caller. */
  readonly scope: AnnotationScope;
  /** Caller verified absolute checkout root and report execution provenance. */
  readonly repositoryRoot: string;
  readonly tier: 1 | 2;
  readonly toolVersion: string;
  readonly changedFiles?: readonly ChangedFile[];
}
export interface FrontendJestAssociation {
  readonly testCaseIndex: number;
  readonly findingId: string;
}

/** Maps the bounded decoded Jest JSON subset. Scope, root and execution are caller attestations. */
export function normalizeFrontendJestReport(
  input: unknown,
  provenance: FrontendJestProvenance,
): NormalizedJunit {
  if (
    !provenance ||
    typeof provenance.reportId !== 'string' ||
    !provenance.reportId.trim() ||
    !provenance.scope ||
    !provenance.expectedScope ||
    !Number.isSafeInteger(provenance.scope.installationId) ||
    provenance.scope.installationId < 1 ||
    !Number.isSafeInteger(provenance.scope.repositoryId) ||
    provenance.scope.repositoryId < 1 ||
    !/^[a-f0-9]{40}$/u.test(provenance.scope.headSha) ||
    (provenance.tier !== 1 && provenance.tier !== 2) ||
    typeof provenance.toolVersion !== 'string' ||
    !provenance.toolVersion.trim() ||
    provenance.toolVersion.length > 128
  )
    throw new NormalizationError('invalid_provenance');
  if (
    provenance.scope.installationId !== provenance.expectedScope.installationId ||
    provenance.scope.repositoryId !== provenance.expectedScope.repositoryId ||
    provenance.scope.headSha !== provenance.expectedScope.headSha
  )
    throw new NormalizationError('invalid_provenance');
  const root = checkedRepositoryRoot(provenance.repositoryRoot, 'invalid_json');
  const changed = indexChangedLines(provenance.changedFiles ?? []);
  const source = record(input);
  if (typeof source.success !== 'boolean') return invalid();
  const testResults = array(source.testResults, MAX_FILES);
  const tests: NormalizedTestCase[] = [];
  const seenFiles = new Set<string>();
  const counts = { passed: 0, failed: 0, error: 0, skipped: 0 };
  let pendingAssertions = 0;
  let todoAssertions = 0;
  let failedSuites = 0,
    passedSuites = 0,
    pendingSuites = 0;
  for (const value of testResults) {
    const file = record(value);
    const rawPath = label(file.name);
    const path = repositoryRelativePath(rawPath, 'invalid_json', root);
    if (seenFiles.has(path)) return invalid();
    seenFiles.add(path);
    if (file.status !== 'passed' && file.status !== 'failed' && file.status !== 'pending')
      return invalid();
    if (file.status === 'failed') failedSuites++;
    else if (file.status === 'pending') pendingSuites++;
    else passedSuites++;
    const assertions = array(file.assertionResults, MAX_ASSERTIONS - tests.length);
    for (const assertionValue of assertions) {
      const assertion = record(assertionValue);
      const title = label(assertion.title);
      const ancestors = array(assertion.ancestorTitles, 64).map(label);
      const name = [...ancestors, title].join(' ');
      if (name.length > 1024) return invalid();
      if (
        (file.status === 'passed' && assertion.status === 'failed') ||
        (file.status === 'pending' && assertion.status !== 'pending' && assertion.status !== 'todo')
      )
        return invalid();
      const status: TestStatus =
        assertion.status === 'passed'
          ? 'passed'
          : assertion.status === 'failed'
            ? 'failed'
            : assertion.status === 'pending' || assertion.status === 'todo'
              ? 'skipped'
              : invalid();
      if (assertion.status === 'pending') pendingAssertions++;
      if (assertion.status === 'todo') todoAssertions++;
      const messages = array(assertion.failureMessages, 100);
      if (
        messages.some((message) => typeof message !== 'string' || message.length > 64_000) ||
        (status !== 'failed' && messages.length > 0)
      )
        return invalid();
      const failure =
        status === 'failed' ? (messages as string[]).join('\n').slice(0, 2000) || null : null;
      tests.push(
        Object.freeze({
          name,
          classname: null,
          status,
          path,
          line: null,
          message: failure,
          change: matchChange(changed, path, null),
        }),
      );
      counts[status]++;
    }
  }
  const expected = [
    ['numTotalTests', tests.length],
    ['numPassedTests', counts.passed],
    ['numFailedTests', counts.failed],
    ['numPendingTests', pendingAssertions],
    ['numTodoTests', todoAssertions],
    ['numTotalTestSuites', testResults.length],
    ['numFailedTestSuites', failedSuites],
    ['numPassedTestSuites', passedSuites],
    ['numPendingTestSuites', pendingSuites],
  ] as const;
  for (const [key, actual] of expected) if (count(source[key]) !== actual) return invalid();
  if (source.success && (counts.failed || failedSuites)) return invalid();
  return Object.freeze({
    format: 'junit-xml',
    source: 'test',
    evidenceLevel: 'test_reproduced',
    tier: provenance.tier,
    tool: Object.freeze({ name: 'jest', version: provenance.toolVersion }),
    summary: Object.freeze({ tests: tests.length, ...counts, failingOnChangedLines: 0 }),
    testCases: Object.freeze(tests),
  });
}

/** Converts separately trusted links; duplicate file/name identities are deliberately ineligible. */
export function associateFrontendJestTests(
  reportId: string,
  report: NormalizedJunit,
  associations: readonly FrontendJestAssociation[],
) {
  if (
    !report ||
    !Array.isArray(report.testCases) ||
    !Array.isArray(associations) ||
    associations.length > MAX_ASSERTIONS
  )
    throw new NormalizationError('invalid_input');
  if (typeof reportId !== 'string' || !reportId.trim())
    throw new NormalizationError('invalid_input');
  const identities = new Map<string, number>();
  for (const test of report.testCases) {
    const key = `${test.path ?? ''}\0${test.name}`;
    identities.set(key, (identities.get(key) ?? 0) + 1);
  }
  const seen = new Set<number>();
  return associations.map((association) => {
    if (
      !association ||
      !Number.isSafeInteger(association.testCaseIndex) ||
      association.testCaseIndex < 0 ||
      typeof association.findingId !== 'string' ||
      !association.findingId.trim() ||
      seen.has(association.testCaseIndex)
    )
      throw new NormalizationError('invalid_input');
    const test = report.testCases[association.testCaseIndex];
    if (
      !test ||
      (test.status !== 'failed' && test.status !== 'error') ||
      identities.get(`${test.path ?? ''}\0${test.name}`) !== 1
    )
      throw new NormalizationError('invalid_input');
    seen.add(association.testCaseIndex);
    return { findingId: association.findingId, reportId, testCaseIndex: association.testCaseIndex };
  });
}
