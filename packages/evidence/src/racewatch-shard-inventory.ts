import { NormalizationError } from './sarif.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import {
  assessRaceWatchFindings,
  type RaceWatchDetectorReport,
  type RaceWatchPairFinding,
} from './racewatch-detector-pairs.js';

export interface RaceWatchShardIdentity {
  readonly detector: RaceWatchDetectorReport['tool'];
  readonly runId: string;
  readonly shardId: string;
}

export interface RaceWatchShardReport extends RaceWatchShardIdentity {
  readonly report: RaceWatchDetectorReport;
}

const MAX_SHARDS = 100;
const ID_MAX_LENGTH = 256;

function validIdentity(identity: RaceWatchShardIdentity): boolean {
  return (
    !!identity &&
    (identity.detector === 'go-race-detector' || identity.detector === 'thread-sanitizer') &&
    typeof identity.runId === 'string' &&
    identity.runId.trim().length > 0 &&
    identity.runId.length <= ID_MAX_LENGTH &&
    typeof identity.shardId === 'string' &&
    identity.shardId.trim().length > 0 &&
    identity.shardId.length <= ID_MAX_LENGTH
  );
}

function identityKey(identity: RaceWatchShardIdentity): string {
  return JSON.stringify([identity.detector, identity.runId, identity.shardId]);
}

function canonicalReport(report: RaceWatchDetectorReport): string {
  const findings = report.findings.map((finding) => ({
    fingerprint: finding.fingerprint,
    accesses: finding.accesses
      .map((access) => [access.source, access.line, access.column, access.mode])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  }));
  findings.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify({
    installationId: report.installationId,
    repositoryId: report.repositoryId,
    headSha: report.headSha,
    tool: report.tool,
    independentlyAttested: report.independentlyAttested,
    processSucceeded: report.processSucceeded,
    sourceMappings: Object.entries(report.sourceMappings).sort(([a], [b]) => a.localeCompare(b)),
    findings,
  });
}

/** Checks expected detector/run/shard coverage before delegating pair assessment. */
export function assessRaceWatchShardInventory<T extends RaceWatchPairFinding>(
  scope: AnnotationScope,
  findings: readonly T[],
  inventory: {
    readonly expected: readonly RaceWatchShardIdentity[];
    readonly reports: readonly RaceWatchShardReport[];
  },
): ReturnType<typeof assessRaceWatchFindings<T>> {
  if (
    !inventory ||
    !Array.isArray(inventory.expected) ||
    !Array.isArray(inventory.reports) ||
    inventory.expected.length > MAX_SHARDS ||
    inventory.reports.length > MAX_SHARDS * 2
  )
    throw new NormalizationError('invalid_input');

  const expected = new Set<string>();
  for (const identity of inventory.expected) {
    if (!validIdentity(identity)) throw new NormalizationError('invalid_input');
    const key = identityKey(identity);
    if (expected.has(key)) throw new NormalizationError('invalid_input');
    expected.add(key);
  }

  const unique = new Map<
    string,
    { readonly report: RaceWatchDetectorReport; readonly canonical: string }
  >();
  for (const entry of inventory.reports) {
    if (
      !entry ||
      !validIdentity(entry) ||
      !entry.report ||
      typeof entry.report !== 'object' ||
      entry.report.tool !== entry.detector ||
      !entry.report.sourceMappings ||
      typeof entry.report.sourceMappings !== 'object' ||
      !Array.isArray(entry.report.findings) ||
      entry.report.findings.some(
        (reported: unknown) =>
          !reported ||
          typeof reported !== 'object' ||
          !Array.isArray((reported as { readonly accesses?: unknown }).accesses),
      )
    )
      throw new NormalizationError('invalid_provenance');
    const key = identityKey(entry);
    if (!expected.has(key)) throw new NormalizationError('invalid_provenance');
    const canonical = canonicalReport(entry.report);
    const prior = unique.get(key);
    if (prior && prior.canonical !== canonical) throw new NormalizationError('invalid_provenance');
    if (!prior) unique.set(key, { report: entry.report, canonical });
  }

  const complete = [...expected].every((key) => unique.has(key));
  return assessRaceWatchFindings(scope, findings, {
    complete,
    reports: [...unique.values()].map(({ report }) => report),
  });
}
