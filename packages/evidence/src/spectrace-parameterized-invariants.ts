import {
  evaluateSpecTraceCi,
  type SpecTraceCiFinding,
  type SpecTraceCiScope,
} from './spectrace-ci.js';
import type { NormalizedJunit, TestStatus } from './junit.js';

export interface SpecTraceParameterizedCase {
  readonly caseId: string;
  /** Exact normalized JUnit classname; null is a meaningful identity value. */
  readonly classname: string | null;
  /** Exact normalized JUnit testcase name. */
  readonly name: string;
  readonly invariantId: string;
}

export interface SpecTraceParameterizedReport {
  readonly scope: SpecTraceCiScope;
  readonly report: NormalizedJunit;
}

export type SpecTraceParameterizedCaseStatus =
  TestStatus | 'missing' | 'duplicate' | 'contradictory';

export interface SpecTraceParameterizedCaseResult {
  readonly caseId: string;
  readonly classname: string | null;
  readonly name: string;
  readonly status: SpecTraceParameterizedCaseStatus;
  readonly observations: number;
}

const validLabel = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= maxLength &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });

const validId = (value: unknown): value is string => validLabel(value, 256);
const validIdentity = (value: unknown): value is string => validLabel(value, 1024);

const identityKey = (classname: string | null, name: string): string =>
  JSON.stringify([classname, name]);

/**
 * Evaluates one invariant against an independently authorized case roster and
 * normalized current-head JUnit snapshot. The roster supplies the only
 * case-to-invariant attribution; display-name parsing and test execution are
 * outside this offline function.
 */
export function evaluateSpecTraceParameterizedInvariant<T extends SpecTraceCiFinding>(input: {
  readonly scope: SpecTraceCiScope;
  readonly invariantId: string;
  readonly finding: T;
  readonly roster: readonly SpecTraceParameterizedCase[];
  readonly reports: readonly SpecTraceParameterizedReport[];
  /** True only when every relevant CI source has been read for this head. */
  readonly complete: boolean;
}): {
  readonly finding: Omit<T, 'evidenceLevel'> & {
    readonly evidenceLevel: T['evidenceLevel'] | 'test_reproduced';
  };
  readonly scope: SpecTraceCiScope;
  readonly invariantId: string;
  readonly source: readonly string[];
  readonly cases: readonly SpecTraceParameterizedCaseResult[];
  readonly explanation: string;
} {
  if (
    !input ||
    !validId(input.invariantId) ||
    !input.finding ||
    input.finding.invariantId !== input.invariantId ||
    !Array.isArray(input.roster) ||
    input.roster.length === 0 ||
    input.roster.length > 20000 ||
    !Array.isArray(input.reports) ||
    input.reports.length > 100 ||
    typeof input.complete !== 'boolean'
  )
    throw new Error('Invalid SpecTrace parameterized invariant input');

  const caseIds = new Set<string>();
  const identityToCase = new Map<string, SpecTraceParameterizedCase>();
  for (const item of input.roster) {
    if (
      !item ||
      !validId(item.caseId) ||
      item.invariantId !== input.invariantId ||
      !(item.classname === null || validIdentity(item.classname)) ||
      !validIdentity(item.name)
    )
      throw new Error('Invalid or mismatched SpecTrace parameterized roster');
    const key = identityKey(item.classname, item.name);
    if (caseIds.has(item.caseId) || identityToCase.has(key))
      throw new Error('Duplicate SpecTrace parameterized roster case');
    caseIds.add(item.caseId);
    identityToCase.set(key, item);
  }

  const observations = new Map<string, TestStatus[]>();
  const linkedReports: {
    readonly scope: SpecTraceCiScope;
    readonly report: NormalizedJunit;
    readonly links: { readonly testIndex: number; readonly invariantId: string }[];
  }[] = [];
  const sources = new Set<string>();
  for (const item of input.reports) {
    if (!item?.report || !Array.isArray(item.report.testCases))
      throw new Error('Invalid SpecTrace parameterized report');
    const report = item.report as NormalizedJunit;
    sources.add(report.tool.name);
    const links: { testIndex: number; invariantId: string }[] = [];
    report.testCases.forEach((testCase, testIndex) => {
      const rosterCase = identityToCase.get(identityKey(testCase.classname, testCase.name));
      if (!rosterCase) return;
      const found = observations.get(rosterCase.caseId) ?? [];
      found.push(testCase.status);
      observations.set(rosterCase.caseId, found);
      if (testCase.status === 'failed') links.push({ testIndex, invariantId: input.invariantId });
    });
    linkedReports.push({ scope: item.scope, report, links });
  }

  const cases = input.roster.map((item): SpecTraceParameterizedCaseResult => {
    const found = observations.get(item.caseId) ?? [];
    const uniqueStatuses = new Set(found);
    const status: SpecTraceParameterizedCaseStatus =
      found.length === 0
        ? 'missing'
        : uniqueStatuses.size > 1
          ? 'contradictory'
          : found.length > 1
            ? 'duplicate'
            : found[0]!;
    return {
      caseId: item.caseId,
      classname: item.classname,
      name: item.name,
      status,
      observations: found.length,
    };
  });

  // Only a single unambiguous observation can contribute evidence. Delegate
  // promotion and its tier, scope, and finding-head checks to the shared rules.
  const uniqueFailedCases = new Set(
    cases.filter((item) => item.status === 'failed').map((item) => item.caseId),
  );
  const allowedIndexes = new Map<NormalizedJunit, Set<number>>();
  for (const item of linkedReports) {
    const indexes = new Set<number>();
    item.report.testCases.forEach((testCase, index) => {
      const rosterCase = identityToCase.get(identityKey(testCase.classname, testCase.name));
      if (rosterCase && uniqueFailedCases.has(rosterCase.caseId)) indexes.add(index);
    });
    allowedIndexes.set(item.report, indexes);
  }
  const delegatedReports = linkedReports.map((item) => ({
    ...item,
    links: item.links.filter((link) => allowedIndexes.get(item.report)?.has(link.testIndex)),
  }));
  const delegated = evaluateSpecTraceCi({
    scope: input.scope,
    findings: [input.finding],
    reports: delegatedReports,
    complete: input.complete,
  });

  const missing = cases.filter((item) => item.status === 'missing').length;
  const executed = cases.filter(
    (item) => item.status === 'passed' || item.status === 'failed',
  ).length;
  const issueCount = cases.filter(
    (item) =>
      item.status === 'skipped' ||
      item.status === 'error' ||
      item.status === 'duplicate' ||
      item.status === 'contradictory',
  ).length;
  const explanation = !input.complete
    ? `CI evidence snapshot is incomplete: ${executed}/${cases.length} cases executed; ${missing} missing; ${issueCount} skipped, errored, duplicate, or contradictory.`
    : sources.size === 0
      ? `No CI evidence available: 0/${cases.length} cases observed; ${missing} missing.`
      : `CI source${sources.size === 1 ? '' : 's'} ${[...sources].sort().join(', ')}: ${executed}/${cases.length} cases executed; ${missing} missing; ${issueCount} skipped, errored, duplicate, or contradictory.`;

  return {
    finding: delegated.findings[0]!,
    scope: input.scope,
    invariantId: input.invariantId,
    source: [...sources].sort(),
    cases,
    explanation: explanation.slice(0, 500),
  };
}
