import type { NormalizedJunit, TestStatus } from './junit.js';
import {
  evaluateSpecTraceCiWithArtifacts,
  type SpecTraceArtifactCaseLink,
  type SpecTraceArtifactInventoryEntry,
  type SpecTraceArtifactReportCopy,
} from './spectrace-artifact-links.js';
import type {
  SpecTraceCiFinding,
  SpecTraceCiResultFinding,
  SpecTraceCiScope,
} from './spectrace-ci.js';

export interface SpecTraceCrossInvariantRosterCase {
  readonly caseId: string;
  readonly invariantId: string;
  readonly artifactId: string;
  readonly testIndex: number;
  readonly scope: SpecTraceCiScope;
}

export type SpecTraceCrossInvariantCaseStatus = TestStatus | 'missing';

export interface SpecTraceCrossInvariantCaseResult {
  readonly caseId: string;
  readonly artifactId: string;
  readonly testIndex: number;
  readonly status: SpecTraceCrossInvariantCaseStatus;
}

export interface SpecTraceCrossInvariantCoverage {
  readonly invariantId: string;
  readonly expectedCaseIds: readonly string[];
  readonly observedCaseIds: readonly string[];
  readonly missingCaseIds: readonly string[];
  readonly cases: readonly SpecTraceCrossInvariantCaseResult[];
}

const MAX_FINDINGS = 20_000;
const MAX_ROSTER = 20_000;
const MAX_INVENTORY = 100;
const MAX_REPORT_COPIES = 200;
const HEAD_SHA = /^[0-9a-f]{40}$/u;

const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 256 &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });

const validScope = (scope: SpecTraceCiScope): boolean =>
  !!scope &&
  validId(scope.tenantId) &&
  Number.isSafeInteger(scope.installationId) &&
  scope.installationId > 0 &&
  Number.isSafeInteger(scope.repositoryId) &&
  scope.repositoryId > 0 &&
  typeof scope.headSha === 'string' &&
  HEAD_SHA.test(scope.headSha);

const sameScope = (left: SpecTraceCiScope, right: SpecTraceCiScope): boolean =>
  left.tenantId === right.tenantId &&
  left.installationId === right.installationId &&
  left.repositoryId === right.repositoryId &&
  left.headSha === right.headSha;

const claimKey = (artifactId: string, testIndex: number): string =>
  `${artifactId}\u0000${testIndex}`;

/**
 * Assesses one shared, already normalized JUnit inventory against multiple
 * independently authorized SpecTrace invariant rosters offline. Associations are
 * resolved strictly by artifact ID and report-local case index; display names
 * are never parsed or matched.
 */
export function evaluateSpecTraceCrossInvariantCaseRoster<T extends SpecTraceCiFinding>(input: {
  readonly scope: SpecTraceCiScope;
  readonly findings: readonly T[];
  readonly roster: readonly SpecTraceCrossInvariantRosterCase[];
  readonly inventory: readonly SpecTraceArtifactInventoryEntry[];
  readonly reportCopies: readonly SpecTraceArtifactReportCopy[];
  /** True only when every relevant CI source has been read for this head. */
  readonly complete: boolean;
}): {
  readonly findings: readonly SpecTraceCiResultFinding<T>[];
  readonly coverage: readonly SpecTraceCrossInvariantCoverage[];
  readonly card: string;
  readonly summary: string;
} {
  if (
    !input ||
    !validScope(input.scope) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.findings) ||
    input.findings.length > MAX_FINDINGS ||
    !Array.isArray(input.roster) ||
    input.roster.length > MAX_ROSTER ||
    !Array.isArray(input.inventory) ||
    input.inventory.length > MAX_INVENTORY ||
    !Array.isArray(input.reportCopies) ||
    input.reportCopies.length > MAX_REPORT_COPIES
  )
    throw new Error('Invalid SpecTrace cross-invariant roster input');

  const seenCaseIds = new Set<string>();
  const seenClaims = new Set<string>();
  for (const entry of input.roster) {
    if (
      !entry ||
      !validId(entry.caseId) ||
      !validId(entry.invariantId) ||
      !validId(entry.artifactId) ||
      !Number.isSafeInteger(entry.testIndex) ||
      entry.testIndex < 0 ||
      seenCaseIds.has(entry.caseId)
    )
      throw new Error('Invalid SpecTrace cross-invariant roster');
    if (!validScope(entry.scope) || !sameScope(entry.scope, input.scope))
      throw new Error('SpecTrace roster scope mismatch');
    const claim = claimKey(entry.artifactId, entry.testIndex);
    if (seenClaims.has(claim)) throw new Error('Invalid SpecTrace artifact link');
    seenCaseIds.add(entry.caseId);
    seenClaims.add(claim);
  }

  const presentArtifacts = new Set<string>();
  for (const copy of input.reportCopies) {
    if (copy && validId(copy.artifactId)) presentArtifacts.add(copy.artifactId);
  }

  const presentLinks: SpecTraceArtifactCaseLink[] = [];
  for (const entry of input.roster) {
    if (presentArtifacts.has(entry.artifactId)) {
      presentLinks.push({
        artifactId: entry.artifactId,
        testIndex: entry.testIndex,
        invariantId: entry.invariantId,
      });
    }
  }

  const evaluated = evaluateSpecTraceCiWithArtifacts({
    scope: input.scope,
    findings: input.findings,
    inventory: input.inventory,
    reportCopies: input.reportCopies,
    links: presentLinks,
    complete: input.complete,
  });

  const canonicalReports = new Map<string, NormalizedJunit>();
  for (const copy of input.reportCopies) {
    if (!canonicalReports.has(copy.artifactId)) {
      canonicalReports.set(copy.artifactId, copy.report);
    }
  }

  const entriesByInvariant = new Map<string, SpecTraceCrossInvariantRosterCase[]>();
  for (const entry of input.roster) {
    const group = entriesByInvariant.get(entry.invariantId) ?? [];
    group.push(entry);
    entriesByInvariant.set(entry.invariantId, group);
  }

  const coverage: SpecTraceCrossInvariantCoverage[] = [...entriesByInvariant.keys()]
    .sort()
    .map((invariantId) => {
      const sortedEntries = [...entriesByInvariant.get(invariantId)!].sort((left, right) =>
        left.caseId.localeCompare(right.caseId),
      );
      const expectedCaseIds: string[] = [];
      const observedCaseIds: string[] = [];
      const missingCaseIds: string[] = [];
      const cases: SpecTraceCrossInvariantCaseResult[] = sortedEntries.map((entry) => {
        expectedCaseIds.push(entry.caseId);
        const testCase = canonicalReports.get(entry.artifactId)?.testCases[entry.testIndex];
        if (!testCase) {
          missingCaseIds.push(entry.caseId);
          return {
            caseId: entry.caseId,
            artifactId: entry.artifactId,
            testIndex: entry.testIndex,
            status: 'missing',
          };
        }
        observedCaseIds.push(entry.caseId);
        return {
          caseId: entry.caseId,
          artifactId: entry.artifactId,
          testIndex: entry.testIndex,
          status: testCase.status,
        };
      });
      return {
        invariantId,
        expectedCaseIds,
        observedCaseIds,
        missingCaseIds,
        cases,
      };
    });

  return {
    findings: evaluated.findings,
    coverage,
    card: evaluated.card,
    summary: evaluated.summary,
  };
}
