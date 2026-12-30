import { repositoryRelativePath } from './changed-lines.js';
import {
  evaluateReleaseGuardCi,
  type ReleaseGuardCiReport,
  type ReleaseGuardFinding,
  type ReleaseGuardScope,
} from './releaseguard-ci.js';
import type { NormalizedJunit } from './junit.js';
import { NormalizationError } from './sarif.js';

export interface ReleaseCompatibilityFinding extends Omit<ReleaseGuardFinding, 'test'> {
  readonly findingId: string;
  readonly reviewedHead: string;
}

export interface ReleaseCompatibilityInventoryEntry {
  readonly reportId: string;
  readonly scope: ReleaseGuardScope;
}

export interface ReleaseCompatibilityReportCopy {
  readonly reportId: string;
  readonly report: NormalizedJunit;
}

export interface ReleaseCompatibilityTestLink {
  readonly reportId: string;
  readonly findingId: string;
  readonly test: { readonly name: string; readonly classname: string; readonly path: string };
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= 256 &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });

/** Resolves trusted finding-to-case links against one authorized, head-bound inventory. */
export function evaluateReleaseCompatibilityLinks(input: {
  readonly scope: ReleaseGuardScope;
  readonly reviewedHead: string;
  readonly findings: readonly ReleaseCompatibilityFinding[];
  readonly inventory: readonly ReleaseCompatibilityInventoryEntry[];
  readonly reportCopies: readonly ReleaseCompatibilityReportCopy[];
  readonly links: readonly ReleaseCompatibilityTestLink[];
  readonly complete: boolean;
}) {
  if (
    !input ||
    !Array.isArray(input.findings) ||
    input.findings.length > 2000 ||
    !Array.isArray(input.inventory) ||
    input.inventory.length > 100 ||
    !Array.isArray(input.reportCopies) ||
    input.reportCopies.length > 200 ||
    !Array.isArray(input.links) ||
    input.links.length > 20000
  )
    throw new NormalizationError('invalid_input');
  if (
    !input.scope ||
    !Number.isSafeInteger(input.scope.installationId) ||
    input.scope.installationId <= 0 ||
    !Number.isSafeInteger(input.scope.repositoryId) ||
    input.scope.repositoryId <= 0 ||
    !/^[0-9a-f]{40}$/u.test(input.scope.headSha) ||
    input.reviewedHead !== input.scope.headSha
  )
    throw new NormalizationError('invalid_provenance');

  const findings = new Map<string, ReleaseCompatibilityFinding>();
  for (const finding of input.findings) {
    if (!finding || !validId(finding.findingId) || findings.has(finding.findingId))
      throw new NormalizationError('invalid_input');
    if (finding.reviewedHead !== input.reviewedHead)
      throw new NormalizationError('invalid_provenance');
    findings.set(finding.findingId, finding);
  }

  const reportsById = new Map<string, ReleaseCompatibilityInventoryEntry>();
  for (const entry of input.inventory) {
    if (!entry || !validId(entry.reportId) || reportsById.has(entry.reportId))
      throw new NormalizationError('invalid_provenance');
    if (
      !entry.scope ||
      entry.scope.installationId !== input.scope.installationId ||
      entry.scope.repositoryId !== input.scope.repositoryId ||
      entry.scope.headSha !== input.reviewedHead
    )
      throw new NormalizationError('invalid_provenance');
    reportsById.set(entry.reportId, entry);
  }

  const canonicalReports = new Map<string, ReleaseCompatibilityReportCopy>();
  for (const copy of input.reportCopies) {
    if (!copy || !validId(copy.reportId) || !reportsById.has(copy.reportId))
      throw new NormalizationError('invalid_provenance');
    const prior = canonicalReports.get(copy.reportId);
    if (prior && JSON.stringify(prior.report) !== JSON.stringify(copy.report))
      throw new NormalizationError('invalid_provenance');
    if (!prior) canonicalReports.set(copy.reportId, copy);
  }

  evaluateReleaseGuardCi({
    scope: input.scope,
    complete: input.complete,
    reports: [...canonicalReports].map(([reportId, copy]) => ({
      ...reportsById.get(reportId)!.scope,
      report: copy.report,
    })),
    findings: [],
  });

  const resolved = new Map<string, { reportId: string; testIndex: number }[]>();
  const seenLinks = new Set<string>();
  for (const link of input.links) {
    const reportCopy = link && canonicalReports.get(link.reportId);
    if (
      !link ||
      !validId(link.reportId) ||
      !reportCopy ||
      !validId(link.findingId) ||
      !findings.has(link.findingId) ||
      !link.test ||
      ![link.test.name, link.test.classname].every((value) => validId(value)) ||
      typeof link.test.path !== 'string' ||
      repositoryRelativePath(link.test.path, 'invalid_input') !== link.test.path
    )
      throw new NormalizationError('invalid_input');
    const key = JSON.stringify([
      link.reportId,
      link.findingId,
      link.test.path,
      link.test.classname,
      link.test.name,
    ]);
    if (seenLinks.has(key)) throw new NormalizationError('invalid_input');
    seenLinks.add(key);
    const matches = reportCopy.report.testCases
      .map((test: NormalizedJunit['testCases'][number], testIndex: number) => ({ test, testIndex }))
      .filter(
        ({
          test,
        }: {
          readonly test: NormalizedJunit['testCases'][number];
          readonly testIndex: number;
        }) =>
          test.name === link.test.name &&
          test.classname === link.test.classname &&
          test.path === link.test.path,
      );
    if (matches.length !== 1) continue;
    const items = resolved.get(link.findingId) ?? [];
    items.push({ reportId: link.reportId, testIndex: matches[0]!.testIndex });
    resolved.set(link.findingId, items);
  }

  const results = [...findings.values()].map((finding) => {
    const linked = resolved.get(finding.findingId) ?? [];
    const reportIds = [...new Set(linked.map(({ reportId }) => reportId))];
    const reportIndexById = new Map(reportIds.map((reportId, index) => [reportId, index]));
    const reports: ReleaseGuardCiReport[] = reportIds.map((reportId) => ({
      ...reportsById.get(reportId)!.scope,
      report: canonicalReports.get(reportId)!.report,
    }));
    const identities = linked.flatMap(({ reportId, testIndex }) => {
      const test = canonicalReports.get(reportId)!.report.testCases[testIndex]!;
      return test.path === null || test.classname === null
        ? []
        : [{ reportId, test: { name: test.name, classname: test.classname, path: test.path } }];
    });
    const evaluated = evaluateReleaseGuardCi({
      scope: input.scope,
      complete: input.complete,
      reports: identities.length === 1 ? reports : [],
      findings: [
        {
          evidenceLevel: finding.evidenceLevel,
          test:
            identities.length === 1
              ? identities[0]!.test
              : { name: 'unlinked', classname: 'unlinked', path: 'unlinked' },
        },
      ],
    });
    const matched = identities.length === 1 && evaluated.findings[0]?.matches[0];
    return {
      findingId: finding.findingId,
      reviewedHead: finding.reviewedHead,
      evidenceLevel: evaluated.findings[0]!.evidenceLevel,
      matches: matched
        ? [
            {
              reportIndex: reportIndexById.get(identities[0]!.reportId)!,
              testIndex: matched.testIndex,
            },
          ]
        : [],
    };
  });
  const message = !input.complete
    ? 'ReleaseGuard CI evidence availability is unknown.'
    : canonicalReports.size === 0
      ? 'No ReleaseGuard CI evidence available.'
      : 'ReleaseGuard CI evidence is available.';
  return { card: message, summary: message, findings: results };
}
