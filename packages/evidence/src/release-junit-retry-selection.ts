import { NormalizationError } from './sarif.js';
import {
  evaluateReleaseGuardCi,
  type ReleaseGuardFinding,
  type ReleaseGuardScope,
} from './releaseguard-ci.js';
import type { NormalizedJunit } from './junit.js';

export interface ReleaseJunitAttemptReport extends ReleaseGuardScope {
  readonly attempt: number;
  readonly upgradePath: string;
  readonly reportId: string;
  readonly report: NormalizedJunit;
}

/** Internal offline adapter. The caller supplies authoritative attempt ordering and shard inventory. */
export function evaluateReleaseJunitRetries(input: {
  readonly scope: ReleaseGuardScope;
  readonly upgradePath: string;
  /** True only when the trusted caller has a complete inventory of attempts. */
  readonly collectionComplete: boolean;
  readonly expectedReportIds: readonly string[];
  readonly reports: readonly ReleaseJunitAttemptReport[];
  readonly findings: readonly ReleaseGuardFinding[];
}) {
  if (
    !input ||
    !input.scope ||
    typeof input.upgradePath !== 'string' ||
    !input.upgradePath.trim() ||
    typeof input.collectionComplete !== 'boolean' ||
    !Array.isArray(input.expectedReportIds) ||
    input.expectedReportIds.length > 100 ||
    input.expectedReportIds.some((id) => typeof id !== 'string' || !id.trim() || id.length > 256) ||
    new Set(input.expectedReportIds).size !== input.expectedReportIds.length ||
    !Array.isArray(input.reports) ||
    input.reports.length > 1000
  )
    throw new NormalizationError('invalid_input');

  for (const entry of input.reports) {
    if (
      !entry ||
      !Number.isSafeInteger(entry.attempt) ||
      entry.attempt < 0 ||
      typeof entry.reportId !== 'string' ||
      !entry.reportId.trim() ||
      entry.reportId.length > 256
    )
      throw new NormalizationError('invalid_input');
    if (
      entry.installationId !== input.scope.installationId ||
      entry.repositoryId !== input.scope.repositoryId ||
      entry.headSha !== input.scope.headSha ||
      entry.upgradePath !== input.upgradePath
    )
      throw new NormalizationError('invalid_provenance');
  }

  const finalOrder = input.reports.reduce<number | undefined>(
    (latest, entry) => (latest === undefined || entry.attempt > latest ? entry.attempt : latest),
    undefined,
  );
  const finalReports =
    finalOrder === undefined ? [] : input.reports.filter((entry) => entry.attempt === finalOrder);
  const byId = new Map<string, ReleaseJunitAttemptReport>();
  let complete = input.collectionComplete && finalReports.length === input.expectedReportIds.length;
  for (const entry of finalReports) {
    if (byId.has(entry.reportId)) complete = false;
    byId.set(entry.reportId, entry);
  }
  complete &&= input.expectedReportIds.every((id) => byId.has(id));

  return evaluateReleaseGuardCi({
    scope: input.scope,
    complete,
    reports: complete
      ? input.expectedReportIds.map((id) => {
          const { installationId, repositoryId, headSha, report } = byId.get(id)!;
          return { installationId, repositoryId, headSha, report };
        })
      : [],
    findings: input.findings,
  });
}
