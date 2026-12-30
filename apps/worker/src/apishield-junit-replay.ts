import type { NormalizedJunit } from '@ctr/evidence';
import { evaluateApiShieldCi } from '@ctr/review';

export interface ApiShieldJunitScope {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}

export interface ApiShieldJunitFinding {
  readonly id: string;
  readonly headSha: string;
  readonly evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
}

export interface ApiShieldJunitReport {
  readonly id: string;
  readonly scope: ApiShieldJunitScope;
  readonly tool: 'schemathesis' | 'pact' | 'newman';
  readonly report: NormalizedJunit;
}

export interface ApiShieldJunitLink {
  readonly reportId: string;
  /** Zero-based position in this normalized report's testCases array. */
  readonly caseIndex: number;
  readonly findingId: string;
}

const tools = new Set(['schemathesis', 'pact', 'newman']);
const levels = new Set(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 200 && /\S/u.test(value);
const validScope = (scope: ApiShieldJunitScope): boolean =>
  !!scope &&
  Number.isSafeInteger(scope.installationId) &&
  scope.installationId > 0 &&
  Number.isSafeInteger(scope.repositoryId) &&
  scope.repositoryId > 0 &&
  typeof scope.headSha === 'string' &&
  /^[a-f0-9]{40}$/u.test(scope.headSha);

/**
 * Replays trusted normalized JUnit reports against an independently scoped finding snapshot.
 * Report and case attribution is explicit; names, paths, lines and report messages are inert.
 */
export function replayApiShieldJunit(input: {
  readonly scope: ApiShieldJunitScope;
  readonly findings: readonly ApiShieldJunitFinding[];
  readonly reports: readonly ApiShieldJunitReport[];
  readonly links: readonly ApiShieldJunitLink[];
}) {
  if (
    !input ||
    !validScope(input.scope) ||
    !Array.isArray(input.findings) ||
    input.findings.length > 1000 ||
    !Array.isArray(input.reports) ||
    input.reports.length > 100 ||
    !Array.isArray(input.links) ||
    input.links.length > 2000
  )
    throw new Error('Invalid APIShield JUnit replay input or missing report collection');

  const findingById = new Map<string, ApiShieldJunitFinding>();
  for (const finding of input.findings) {
    if (!finding || !validId(finding.id) || !levels.has(finding.evidenceLevel))
      throw new Error('Invalid APIShield finding');
    if (finding.headSha !== input.scope.headSha) throw new Error('APIShield finding head mismatch');
    if (findingById.has(finding.id)) throw new Error('Duplicate APIShield finding ID');
    findingById.set(finding.id, finding);
  }

  const reports = new Map<string, ApiShieldJunitReport>();
  for (const item of input.reports) {
    if (!item || !validId(item.id) || reports.has(item.id))
      throw new Error('Invalid or duplicate APIShield report ID');
    if (
      !validScope(item.scope) ||
      item.scope.installationId !== input.scope.installationId ||
      item.scope.repositoryId !== input.scope.repositoryId ||
      item.scope.headSha !== input.scope.headSha
    )
      throw new Error('APIShield report scope mismatch');
    const report = item.report;
    if (
      !report ||
      report.format !== 'junit-xml' ||
      report.source !== 'test' ||
      report.evidenceLevel !== 'test_reproduced' ||
      ![0, 1, 2].includes(report.tier) ||
      !tools.has(item.tool) ||
      report.tool?.name !== item.tool ||
      !Array.isArray(report.testCases) ||
      report.testCases.length > 20000
    )
      throw new Error('Invalid APIShield JUnit report');
    reports.set(item.id, item);
  }

  const linksByCase = new Map<string, ApiShieldJunitLink>();
  for (const link of input.links) {
    const item = link && reports.get(link.reportId);
    if (
      !item ||
      !Number.isSafeInteger(link.caseIndex) ||
      link.caseIndex < 0 ||
      link.caseIndex >= item.report.testCases.length ||
      !validId(link.findingId)
    )
      throw new Error('Invalid APIShield JUnit case link');
    const key = `${link.reportId}\u0000${link.caseIndex}`;
    if (linksByCase.has(key)) throw new Error('Ambiguous APIShield JUnit case attribution');
    linksByCase.set(key, link);
  }

  const evidence: Array<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    id: string;
    tool: 'schemathesis' | 'pact' | 'newman';
    tier: 1 | 2;
    source: 'test';
    outcome: 'failed' | 'passed' | 'skipped';
    matchedFindingId: string | null;
  }> = [];
  const errors: Array<{ reportId: string; caseIndex: number }> = [];
  const unmatched: Array<{ reportId: string; caseIndex: number }> = [];
  for (const [reportId, item] of reports) {
    const tool = item.tool;
    for (const [caseIndex, testCase] of item.report.testCases.entries()) {
      const key = `${reportId}\u0000${caseIndex}`;
      const link = linksByCase.get(key);
      if (testCase.status === 'error') {
        errors.push({ reportId, caseIndex });
        continue;
      }
      if (!link || !findingById.has(link.findingId)) {
        unmatched.push({ reportId, caseIndex });
        continue;
      }
      if (item.report.tier === 0) {
        unmatched.push({ reportId, caseIndex });
        continue;
      }
      evidence.push({
        ...input.scope,
        // The evaluator needs uniqueness only within this snapshot; report IDs can be 200 chars.
        id: `junit-${evidence.length}`,
        tool,
        tier: item.report.tier,
        source: 'test',
        outcome: testCase.status,
        matchedFindingId: link.findingId,
      });
    }
  }

  const evaluation = evaluateApiShieldCi({
    scope: input.scope,
    complete: true,
    findings: input.findings.map(({ id, evidenceLevel }) => ({ id, evidenceLevel })),
    evidence,
  });
  return { evaluation, errors, unmatched };
}
