import { NormalizationError } from './sarif.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import type { RaceWatchLevel } from './race-watch.js';

export type RaceWatchAccessMode = 'read' | 'write' | 'atomic-read' | 'atomic-write';

export interface RaceWatchMappedAccess {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly mode: RaceWatchAccessMode;
}

export interface RaceWatchDetectorFinding {
  readonly fingerprint: string;
  readonly accesses: readonly [RaceWatchMappedAccess, RaceWatchMappedAccess];
}

export interface RaceWatchDetectorReport extends AnnotationScope {
  readonly tool: 'go-race-detector' | 'thread-sanitizer';
  /** Set only by the trusted execution boundary, never from detector output. */
  readonly independentlyAttested: boolean;
  readonly processSucceeded: boolean;
  /** Detector source identifiers mapped by the trusted caller to repository locations. */
  readonly sourceMappings: Readonly<Record<string, string>>;
  readonly findings: readonly {
    readonly fingerprint: string;
    readonly accesses: readonly [
      {
        readonly source: string;
        readonly line: number;
        readonly column: number;
        readonly mode: RaceWatchAccessMode;
      },
      {
        readonly source: string;
        readonly line: number;
        readonly column: number;
        readonly mode: RaceWatchAccessMode;
      },
    ];
  }[];
}

export interface RaceWatchPairFinding {
  readonly fingerprint: string;
  readonly headSha: string;
  readonly evidenceLevel: RaceWatchLevel;
  readonly accesses: readonly [RaceWatchMappedAccess, RaceWatchMappedAccess];
}

const levels: readonly RaceWatchLevel[] = [
  'model_inferred',
  'static_tool',
  'test_reproduced',
  'runtime_verified',
];
const modes: readonly RaceWatchAccessMode[] = ['read', 'write', 'atomic-read', 'atomic-write'];
const MAX_FINDINGS = 2_000;
const MAX_REPORTS = 100;
const MAX_COMPARISONS = 20_000;
const SHA = /^[a-f0-9]{40}$/;

function validScope(value: AnnotationScope): boolean {
  return (
    !!value &&
    Number.isSafeInteger(value.installationId) &&
    value.installationId > 0 &&
    Number.isSafeInteger(value.repositoryId) &&
    value.repositoryId > 0 &&
    typeof value.headSha === 'string' &&
    SHA.test(value.headSha)
  );
}

function siteKey(site: RaceWatchMappedAccess): string {
  return JSON.stringify([site.path, site.line, site.column, site.mode]);
}

function pairKey(sites: readonly [RaceWatchMappedAccess, RaceWatchMappedAccess]): string {
  return [siteKey(sites[0]), siteKey(sites[1])].sort().join('|');
}

function validAccess(value: RaceWatchMappedAccess): boolean {
  return (
    !!value &&
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    value.path.length <= 1024 &&
    Number.isSafeInteger(value.line) &&
    value.line > 0 &&
    Number.isSafeInteger(value.column) &&
    value.column > 0 &&
    modes.includes(value.mode)
  );
}

/** Matches trusted finding associations to both mapped accesses from bounded detector reports. */
export function assessRaceWatchFindings<T extends RaceWatchPairFinding>(
  scope: AnnotationScope,
  findings: readonly T[],
  snapshot: { readonly complete: boolean; readonly reports: readonly RaceWatchDetectorReport[] },
): {
  readonly findings: readonly (Omit<T, 'evidenceLevel'> & {
    readonly evidenceLevel: RaceWatchLevel;
  })[];
  readonly card: string;
  readonly summary: string;
} {
  if (
    !validScope(scope) ||
    !Array.isArray(findings) ||
    findings.length > MAX_FINDINGS ||
    !snapshot ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.reports) ||
    snapshot.reports.length > MAX_REPORTS ||
    Math.max(1, findings.length) * snapshot.reports.length > MAX_COMPARISONS
  )
    throw new NormalizationError('invalid_input');

  const findingsByFingerprint = new Map<string, string>();
  for (const finding of findings) {
    if (
      !finding ||
      typeof finding.fingerprint !== 'string' ||
      !finding.fingerprint.trim() ||
      finding.fingerprint.length > 1024 ||
      findingsByFingerprint.has(finding.fingerprint) ||
      finding.headSha !== scope.headSha ||
      !levels.includes(finding.evidenceLevel) ||
      !Array.isArray(finding.accesses) ||
      finding.accesses.length !== 2 ||
      !finding.accesses.every(validAccess)
    )
      throw new NormalizationError('invalid_input');
    findingsByFingerprint.set(finding.fingerprint, pairKey(finding.accesses));
  }

  const reproduced = new Set<string>();
  let observed = false;
  for (const report of snapshot.reports) {
    if (
      !validScope(report) ||
      report.installationId !== scope.installationId ||
      report.repositoryId !== scope.repositoryId ||
      report.headSha !== scope.headSha
    )
      throw new NormalizationError('invalid_provenance');
    if (
      !['go-race-detector', 'thread-sanitizer'].includes(report.tool) ||
      typeof report.independentlyAttested !== 'boolean' ||
      typeof report.processSucceeded !== 'boolean' ||
      !report.sourceMappings ||
      typeof report.sourceMappings !== 'object' ||
      !Array.isArray(report.findings) ||
      report.findings.length > MAX_FINDINGS
    )
      throw new NormalizationError('invalid_provenance');
    observed ||= report.findings.length > 0;
    if (!snapshot.complete || !report.independentlyAttested || !report.processSucceeded) continue;
    for (const reported of report.findings) {
      if (
        !reported ||
        typeof reported.fingerprint !== 'string' ||
        !reported.fingerprint.trim() ||
        !Array.isArray(reported.accesses) ||
        reported.accesses.length !== 2
      )
        continue;
      const expectedPairKey = findingsByFingerprint.get(reported.fingerprint);
      if (expectedPairKey === undefined || reproduced.has(reported.fingerprint)) continue;
      const mapped = reported.accesses.map(
        (access: {
          readonly source: string;
          readonly line: number;
          readonly column: number;
          readonly mode: RaceWatchAccessMode;
        }) => {
          if (
            !access ||
            typeof access.source !== 'string' ||
            !Number.isSafeInteger(access.line) ||
            !Number.isSafeInteger(access.column) ||
            !modes.includes(access.mode)
          )
            return undefined;
          const path = report.sourceMappings[access.source];
          if (typeof path !== 'string' || !path) return undefined;
          const result = { path, line: access.line, column: access.column, mode: access.mode };
          return validAccess(result) ? result : undefined;
        },
      );
      if (!mapped[0] || !mapped[1]) continue;
      const pair = mapped as [RaceWatchMappedAccess, RaceWatchMappedAccess];
      if (expectedPairKey === pairKey(pair)) reproduced.add(reported.fingerprint);
    }
  }

  const projected = findings.map((finding) => {
    const prior = levels.indexOf(finding.evidenceLevel);
    const next = reproduced.has(finding.fingerprint) ? Math.max(prior, 2) : prior;
    return Object.freeze({ ...finding, evidenceLevel: levels[next]! });
  });
  const message = !snapshot.complete
    ? 'RaceWatch observation availability is unknown.'
    : !observed
      ? 'No RaceWatch observations available.'
      : 'RaceWatch observations available.';
  return Object.freeze({ findings: Object.freeze(projected), card: message, summary: message });
}
