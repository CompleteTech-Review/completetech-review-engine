import type { NormalizedJunit, TestStatus } from './junit.js';
import { NormalizationError } from './sarif.js';

const MAX_REPORTS = 100;
const MAX_CASES = 20_000;
const MAX_LABEL = 256;
const FAILED = new Set<TestStatus>(['failed', 'error']);

export interface FrameworkTestReport {
  readonly id: string;
  /** Trusted attribution supplied by the caller, not read from test names. */
  readonly project: string;
  readonly framework: string;
  readonly suite: string;
  readonly evidence: NormalizedJunit;
}

export interface FrameworkTestSnapshot {
  readonly revision: string;
  readonly complete: boolean;
  readonly reports: readonly FrameworkTestReport[];
  /** Explicit suites known to be incomplete, encoded as project/framework/suite keys. */
  readonly incompleteSuites?: readonly string[];
  /** Caller attestation that the revision's head provenance is uniform. */
  readonly provenance?: 'uniform' | 'mixed';
}

export interface FrameworkTestIdentity {
  readonly project: string;
  readonly framework: string;
  readonly suite: string;
  readonly path: string | null;
  readonly classname: string | null;
  readonly name: string;
}

export interface FrameworkTestDelta {
  readonly identity: FrameworkTestIdentity;
  readonly before: readonly TestStatus[];
  readonly after: readonly TestStatus[];
  readonly evidenceLevel: 'test_reproduced';
}

export interface FrameworkTestCaseDelta {
  readonly regressions: readonly FrameworkTestDelta[];
  readonly persistentFailures: readonly FrameworkTestDelta[];
  readonly skipped: readonly FrameworkTestDelta[];
  readonly removed: readonly FrameworkTestDelta[];
  readonly newFailures: readonly FrameworkTestDelta[];
  readonly corrected: readonly FrameworkTestDelta[];
  readonly ambiguous: readonly FrameworkTestDelta[];
}

const invalid = (): never => {
  throw new NormalizationError('invalid_input');
};
const label = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_LABEL;

function key(identity: FrameworkTestIdentity): string {
  return JSON.stringify([
    identity.project,
    identity.framework,
    identity.suite,
    identity.path,
    identity.classname,
    identity.name,
  ]);
}

function collect(
  snapshot: FrameworkTestSnapshot,
  maxReports: number,
  maxCases: number,
): Map<string, { identity: FrameworkTestIdentity; statuses: TestStatus[]; duplicate: boolean }> {
  if (
    !snapshot ||
    !label(snapshot.revision) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.reports) ||
    snapshot.reports.length > maxReports ||
    (snapshot.provenance !== undefined &&
      snapshot.provenance !== 'uniform' &&
      snapshot.provenance !== 'mixed') ||
    (snapshot.incompleteSuites !== undefined &&
      (!Array.isArray(snapshot.incompleteSuites) || snapshot.incompleteSuites.length > MAX_REPORTS))
  )
    invalid();
  const cases = new Map<
    string,
    { identity: FrameworkTestIdentity; statuses: TestStatus[]; duplicate: boolean }
  >();
  let count = 0;
  const reportIds = new Set<string>();
  for (const report of snapshot.reports) {
    if (
      !report ||
      !label(report.id) ||
      reportIds.has(report.id) ||
      !label(report.project) ||
      !label(report.framework) ||
      !label(report.suite) ||
      report.framework !== report.evidence?.tool?.name ||
      report.evidence?.format !== 'junit-xml' ||
      report.evidence.source !== 'test' ||
      report.evidence.evidenceLevel !== 'test_reproduced' ||
      !Array.isArray(report.evidence.testCases)
    )
      invalid();
    reportIds.add(report.id);
    count += report.evidence.testCases.length;
    if (count > maxCases) throw new NormalizationError('size_limit');
    const reportCaseKeys = new Set<string>();
    for (const test of report.evidence.testCases) {
      if (
        !test ||
        !['passed', 'failed', 'error', 'skipped'].includes(test.status) ||
        (test.path !== null && !label(test.path)) ||
        (test.classname !== null && !label(test.classname)) ||
        !label(test.name)
      )
        invalid();
      const identity = Object.freeze({
        project: report.project,
        framework: report.framework,
        suite: report.suite,
        path: test.path,
        classname: test.classname,
        name: test.name,
      });
      const identityKey = key(identity);
      const inReportAlready = reportCaseKeys.has(identityKey);
      reportCaseKeys.add(identityKey);
      const prior = cases.get(identityKey);
      if (prior) {
        prior.statuses.push(test.status);
        prior.duplicate ||= inReportAlready;
      } else
        cases.set(identityKey, { identity, statuses: [test.status], duplicate: inReportAlready });
    }
  }
  return cases;
}

const failed = (statuses: readonly TestStatus[]) => statuses.some((status) => FAILED.has(status));
const conflict = (statuses: readonly TestStatus[]) =>
  new Set(statuses.map((status) => (FAILED.has(status) ? 'failed' : status))).size > 1;
const suiteKey = (identity: FrameworkTestIdentity) =>
  `${identity.project}/${identity.framework}/${identity.suite}`;

/** Compare normalized caller supplied JUnit snapshots. No name or outcome creates a finding link. */
export function compareFrameworkTestCaseDeltas(input: {
  readonly base: FrameworkTestSnapshot;
  readonly head: FrameworkTestSnapshot;
  readonly maxReports?: number;
  readonly maxCases?: number;
}): FrameworkTestCaseDelta {
  if (
    !input ||
    (input.maxReports !== undefined &&
      (!Number.isSafeInteger(input.maxReports) ||
        input.maxReports < 1 ||
        input.maxReports > MAX_REPORTS)) ||
    (input.maxCases !== undefined &&
      (!Number.isSafeInteger(input.maxCases) || input.maxCases < 1 || input.maxCases > MAX_CASES))
  )
    invalid();
  const maxReports = input.maxReports ?? MAX_REPORTS;
  const maxCases = input.maxCases ?? MAX_CASES;
  const base = collect(input.base, maxReports, maxCases);
  const head = collect(input.head, maxReports, maxCases);
  const out: Record<keyof FrameworkTestCaseDelta, FrameworkTestDelta[]> = {
    regressions: [],
    persistentFailures: [],
    skipped: [],
    removed: [],
    newFailures: [],
    corrected: [],
    ambiguous: [],
  };
  const complete =
    input.base.complete &&
    input.head.complete &&
    input.base.provenance !== 'mixed' &&
    input.head.provenance !== 'mixed';
  const incompleteSuites = new Set([
    ...(input.base.incompleteSuites ?? []),
    ...(input.head.incompleteSuites ?? []),
  ]);
  const keys = [...new Set([...base.keys(), ...head.keys()])].sort();
  for (const identityKey of keys) {
    const before = base.get(identityKey);
    const after = head.get(identityKey);
    const identity = (after ?? before)!.identity;
    const beforeStatuses = before?.statuses ?? [];
    const afterStatuses = after?.statuses ?? [];
    const delta = Object.freeze({
      identity,
      before: Object.freeze([...beforeStatuses].sort()),
      after: Object.freeze([...afterStatuses].sort()),
      evidenceLevel: 'test_reproduced' as const,
    });
    if (
      before?.duplicate ||
      after?.duplicate ||
      (before && conflict(beforeStatuses)) ||
      (after && conflict(afterStatuses))
    ) {
      out.ambiguous.push(delta);
      continue;
    }
    if (!complete || incompleteSuites.has(suiteKey(identity))) continue;
    if (!before) {
      if (failed(afterStatuses)) out.newFailures.push(delta);
      continue;
    }
    if (!after) {
      out.removed.push(delta);
      continue;
    }
    if (afterStatuses.includes('skipped')) {
      out.skipped.push(delta);
      continue;
    }
    if (failed(beforeStatuses) && failed(afterStatuses)) out.persistentFailures.push(delta);
    else if (!failed(beforeStatuses) && failed(afterStatuses)) out.regressions.push(delta);
    else if (failed(beforeStatuses) && !failed(afterStatuses)) out.corrected.push(delta);
  }
  for (const values of Object.values(out))
    values.sort((a, b) => key(a.identity).localeCompare(key(b.identity)));
  return Object.freeze({
    regressions: Object.freeze(out.regressions),
    persistentFailures: Object.freeze(out.persistentFailures),
    skipped: Object.freeze(out.skipped),
    removed: Object.freeze(out.removed),
    newFailures: Object.freeze(out.newFailures),
    corrected: Object.freeze(out.corrected),
    ambiguous: Object.freeze(out.ambiguous),
  });
}
