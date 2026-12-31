import type { NormalizedJunit } from '@ctr/evidence';
import { assessAccessFirstPlaywrightJunit } from '@ctr/review';

export interface AccessFirstPlaywrightJunitScope {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}

export interface AccessFirstPlaywrightJunitFinding {
  readonly id: string;
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
  readonly rule: string;
  readonly target: string;
  readonly findingType: 'semantics' | 'aria' | 'keyboard' | 'focus' | 'contrast';
  readonly evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
  readonly evidence: { readonly source: 'model' | 'static_tool' | 'test'; readonly tier: 0 | 1 };
}

export interface AccessFirstPlaywrightJunitReport {
  readonly id: string;
  readonly scope: AccessFirstPlaywrightJunitScope;
  readonly report: NormalizedJunit;
}

export interface AccessFirstPlaywrightJunitLink {
  readonly reportId: string;
  /** Zero-based position in this normalized report's testCases array. */
  readonly caseIndex: number;
  readonly findingId: string;
  readonly rule: string;
  readonly target: string;
  readonly verified: true;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
const validScope = (scope: AccessFirstPlaywrightJunitScope): boolean =>
  !!scope &&
  Number.isSafeInteger(scope.installationId) &&
  scope.installationId > 0 &&
  Number.isSafeInteger(scope.repositoryId) &&
  scope.repositoryId > 0 &&
  typeof scope.headSha === 'string' &&
  /^[a-f0-9]{40}$/u.test(scope.headSha);

/**
 * Projects trusted normalized Tier 1 Playwright JUnit into AccessFirst assessments.
 * The caller authenticates report provenance and independently verifies each
 * report/case/rule/target association before supplying it here.
 */
export function replayAccessFirstPlaywrightJunit(input: {
  readonly scope: AccessFirstPlaywrightJunitScope;
  readonly complete: boolean;
  readonly findings: readonly AccessFirstPlaywrightJunitFinding[];
  readonly reports: readonly AccessFirstPlaywrightJunitReport[];
  readonly links: readonly AccessFirstPlaywrightJunitLink[];
}) {
  if (
    !input ||
    !validScope(input.scope) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.findings) ||
    input.findings.length > 1000 ||
    !Array.isArray(input.reports) ||
    input.reports.length > 200 ||
    !Array.isArray(input.links) ||
    input.links.length > 2000
  )
    throw new Error('Invalid AccessFirst JUnit replay input or missing report collection');

  const findings = new Map<string, AccessFirstPlaywrightJunitFinding>();
  for (const finding of input.findings) {
    if (!finding || !validId(finding.id)) throw new Error('Invalid AccessFirst finding');
    if (
      finding.installationId !== input.scope.installationId ||
      finding.repositoryId !== input.scope.repositoryId ||
      finding.headSha !== input.scope.headSha
    )
      throw new Error('AccessFirst finding scope mismatch');
    if (findings.has(finding.id)) throw new Error('Duplicate AccessFirst finding ID');
    findings.set(finding.id, finding);
  }

  const reports = new Map<string, AccessFirstPlaywrightJunitReport>();
  for (const item of input.reports) {
    if (!item || !validId(item.id) || reports.has(item.id))
      throw new Error('Invalid or duplicate AccessFirst report ID');
    if (
      !validScope(item.scope) ||
      item.scope.installationId !== input.scope.installationId ||
      item.scope.repositoryId !== input.scope.repositoryId ||
      item.scope.headSha !== input.scope.headSha
    )
      throw new Error('AccessFirst report scope mismatch');
    const report = item.report;
    if (
      !report ||
      report.format !== 'junit-xml' ||
      report.source !== 'test' ||
      report.evidenceLevel !== 'test_reproduced' ||
      report.tier !== 1 ||
      report.tool?.name !== 'playwright-keyboard-focus' ||
      !Array.isArray(report.testCases) ||
      report.testCases.length > 20_000
    )
      throw new Error('Invalid AccessFirst Playwright JUnit report');
    reports.set(item.id, item);
  }
  if ([...reports.values()].reduce((total, item) => total + item.report.testCases.length, 0) > 2000)
    throw new Error('Too many AccessFirst Playwright JUnit cases');

  const linksByCase = new Map<string, AccessFirstPlaywrightJunitLink>();
  for (const link of input.links) {
    const item = link && reports.get(link.reportId);
    if (
      !item ||
      !Number.isSafeInteger(link.caseIndex) ||
      link.caseIndex < 0 ||
      link.caseIndex >= item.report.testCases.length ||
      !validId(link.findingId) ||
      !validId(link.rule) ||
      !validId(link.target) ||
      link.verified !== true
    )
      throw new Error('Invalid AccessFirst JUnit case association');
    const key = `${link.reportId}\u0000${link.caseIndex}`;
    if (linksByCase.has(key)) throw new Error('Duplicate AccessFirst JUnit case association');
    linksByCase.set(key, link);
  }

  const errors: Array<{ reportId: string; caseIndex: number }> = [];
  const unmatched = [...linksByCase.values()]
    .filter((link) => !findings.has(link.findingId))
    .map(({ reportId, caseIndex }) => ({ reportId, caseIndex }));
  const reportCases = [...reports].map(([reportId, item]) => ({
    id: reportId,
    ...input.scope,
    cases: item.report.testCases.map((testCase, caseIndex) => {
      if (testCase.status === 'error') errors.push({ reportId, caseIndex });
      return {
        index: caseIndex,
        // Infrastructure errors are deliberately non-evidence in the evaluator.
        outcome: testCase.status === 'error' ? ('skipped' as const) : testCase.status,
      };
    }),
  }));

  const assessments = [...findings.values()].map((finding) => {
    const associations: Array<{
      reportId: string;
      caseIndex: number;
      rule: string;
      target: string;
      verified: true;
    }> = [];
    for (const link of linksByCase.values()) {
      if (link.findingId === finding.id) {
        associations.push({
          reportId: link.reportId,
          caseIndex: link.caseIndex,
          rule: link.rule,
          target: link.target,
          verified: true,
        });
      }
    }
    const result = assessAccessFirstPlaywrightJunit({
      scope: input.scope,
      finding: {
        installationId: finding.installationId,
        repositoryId: finding.repositoryId,
        headSha: finding.headSha,
        rule: finding.rule,
        target: finding.target,
        findingType: finding.findingType,
        evidenceLevel: finding.evidenceLevel,
        evidence: finding.evidence,
      },
      complete: input.complete,
      reports: reportCases,
      associations,
    });
    return { id: finding.id, ...result };
  });
  return { findings: assessments, errors, unmatched };
}
