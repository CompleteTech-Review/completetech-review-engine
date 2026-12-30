import { NormalizationError } from './sarif.js';

export interface CargoSemverScope {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}

export interface CargoSemverExecutionBinding extends CargoSemverScope {
  readonly tier: 1;
  readonly tool: 'cargo-semver-checks';
  readonly executionId: string;
  readonly crateName: string;
  readonly baselineVersion: string;
  readonly candidateVersion: string;
}

export interface CargoSemverObservation {
  readonly crateName: string;
  readonly crateVersion: string;
  readonly publicItem: string;
  readonly outcome: 'breaking' | 'compatible' | 'inconclusive';
  /** Diagnostic text is bounded and never interpreted as proof. */
  readonly reportText?: string;
}

export interface CargoSemverReport extends CargoSemverScope {
  readonly execution: CargoSemverExecutionBinding;
  readonly observations: readonly CargoSemverObservation[];
}

export interface CargoSemverFinding {
  readonly id: string;
  readonly evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
  readonly crateName: string;
  readonly crateVersion: string;
  readonly publicItem: string;
}

/** A trusted caller-authorized association; report content cannot create this link. */
export interface CargoSemverFindingLink {
  readonly findingId: string;
  readonly reportIndex: number;
  readonly observationIndex: number;
}

/** Offline assessment of bounded, normalized Tier 1 Cargo semver observations. */
export function evaluateCargoSemverEvidence(input: {
  readonly scope: CargoSemverScope;
  readonly complete: boolean;
  readonly reports: readonly CargoSemverReport[];
  readonly findings: readonly CargoSemverFinding[];
  readonly authorizedLinks: readonly CargoSemverFindingLink[];
  /** IDs whose test reproduction was independently established by the caller. */
  readonly independentlyReproducedFindingIds?: readonly string[];
}): {
  readonly card: string;
  readonly summary: string;
  readonly findings: readonly {
    readonly evidenceLevel: CargoSemverFinding['evidenceLevel'];
    readonly status:
      | 'matching_failure'
      | 'passing_check'
      | 'ambiguous'
      | 'unrelated_checks'
      | 'incomplete'
      | 'absent';
    readonly matches: readonly {
      readonly reportIndex: number;
      readonly observationIndex: number;
    }[];
  }[];
} {
  const validScope = (scope: CargoSemverScope) =>
    scope &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    /^[a-f0-9]{40}$/.test(scope.headSha);
  const identity = (value: unknown) =>
    typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim() === value;
  const version = (value: unknown) =>
    typeof value === 'string' &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
      value,
    );
  if (
    !input ||
    !validScope(input.scope) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.reports) ||
    input.reports.length > 100 ||
    !Array.isArray(input.findings) ||
    input.findings.length > 2000 ||
    !Array.isArray(input.authorizedLinks) ||
    input.authorizedLinks.length > 10000 ||
    (input.independentlyReproducedFindingIds !== undefined &&
      (!Array.isArray(input.independentlyReproducedFindingIds) ||
        input.independentlyReproducedFindingIds.length > 2000))
  )
    throw new NormalizationError('invalid_input');

  let total = 0;
  for (const report of input.reports) {
    const execution = report?.execution;
    if (
      !report ||
      !validScope(report) ||
      report.installationId !== input.scope.installationId ||
      report.repositoryId !== input.scope.repositoryId ||
      report.headSha !== input.scope.headSha ||
      !execution ||
      !validScope(execution) ||
      execution.installationId !== input.scope.installationId ||
      execution.repositoryId !== input.scope.repositoryId ||
      execution.headSha !== input.scope.headSha ||
      execution.tier !== 1 ||
      execution.tool !== 'cargo-semver-checks' ||
      !identity(execution.executionId) ||
      !identity(execution.crateName) ||
      !version(execution.baselineVersion) ||
      !version(execution.candidateVersion) ||
      execution.baselineVersion === execution.candidateVersion ||
      !Array.isArray(report.observations) ||
      report.observations.length > 500
    )
      throw new NormalizationError('invalid_provenance');
    total += report.observations.length;
    if (total > 20000) throw new NormalizationError('size_limit');
    for (const observation of report.observations) {
      if (
        !observation ||
        !identity(observation.crateName) ||
        !version(observation.crateVersion) ||
        !identity(observation.publicItem) ||
        !['breaking', 'compatible', 'inconclusive'].includes(observation.outcome) ||
        (observation.reportText !== undefined &&
          (typeof observation.reportText !== 'string' || observation.reportText.length > 4096))
      )
        throw new NormalizationError('invalid_input');
      if (
        observation.crateName !== execution.crateName ||
        observation.crateVersion !== execution.candidateVersion
      )
        throw new NormalizationError('invalid_provenance');
    }
  }
  const findingsById = new Map<string, CargoSemverFinding>();
  for (const finding of input.findings) {
    if (
      !finding ||
      !identity(finding.id) ||
      findingsById.has(finding.id) ||
      !['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified'].includes(
        finding.evidenceLevel,
      ) ||
      !identity(finding.crateName) ||
      !version(finding.crateVersion) ||
      !identity(finding.publicItem)
    )
      throw new NormalizationError('invalid_input');
    findingsById.set(finding.id, finding);
  }
  const linkKeys = new Set<string>();
  for (const link of input.authorizedLinks) {
    if (
      !link ||
      !findingsById.has(link.findingId) ||
      !Number.isSafeInteger(link.reportIndex) ||
      link.reportIndex < 0 ||
      link.reportIndex >= input.reports.length ||
      !Number.isSafeInteger(link.observationIndex) ||
      link.observationIndex < 0 ||
      link.observationIndex >= input.reports[link.reportIndex]!.observations.length
    )
      throw new NormalizationError('invalid_input');
    const key = `${link.findingId}:${link.reportIndex}:${link.observationIndex}`;
    if (linkKeys.has(key)) throw new NormalizationError('invalid_input');
    linkKeys.add(key);
  }
  const reproduced = new Set(input.independentlyReproducedFindingIds ?? []);
  if ([...reproduced].some((id) => !findingsById.has(id)))
    throw new NormalizationError('invalid_input');

  const results = input.findings.map((finding) => {
    const linked = input.authorizedLinks.flatMap((link) => {
      if (link.findingId !== finding.id) return [];
      const observation = input.reports[link.reportIndex]!.observations[link.observationIndex]!;
      return observation.crateName === finding.crateName &&
        observation.crateVersion === finding.crateVersion &&
        observation.publicItem === finding.publicItem
        ? [
            {
              reportIndex: link.reportIndex,
              observationIndex: link.observationIndex,
              outcome: observation.outcome,
            },
          ]
        : [];
    });
    const breaking = linked.filter((entry) => entry.outcome === 'breaking');
    const passing = linked.filter((entry) => entry.outcome === 'compatible');
    const uniqueBreaking = breaking.length === 1 && linked.length === 1;
    const matches = uniqueBreaking
      ? [{ reportIndex: breaking[0]!.reportIndex, observationIndex: breaking[0]!.observationIndex }]
      : [];
    const status = !input.complete
      ? ('incomplete' as const)
      : input.reports.length === 0
        ? ('absent' as const)
        : uniqueBreaking
          ? ('matching_failure' as const)
          : linked.length > 0 && passing.length === linked.length
            ? ('passing_check' as const)
            : breaking.length > 0 || linked.some((entry) => entry.outcome === 'inconclusive')
              ? ('ambiguous' as const)
              : ('unrelated_checks' as const);
    const evidenceLevel =
      input.complete &&
      uniqueBreaking &&
      reproduced.has(finding.id) &&
      (finding.evidenceLevel === 'model_inferred' || finding.evidenceLevel === 'static_tool')
        ? ('test_reproduced' as const)
        : finding.evidenceLevel;
    return { evidenceLevel, status, matches };
  });
  const message = !input.complete
    ? 'Cargo semver evidence snapshot is incomplete; results are unknown.'
    : input.reports.length === 0
      ? 'No Cargo semver evidence is available.'
      : results.some((result) => result.status === 'matching_failure')
        ? 'Cargo semver evidence includes matching compatibility failures; static checks do not establish runtime reproduction.'
        : results.some((result) => result.status === 'ambiguous')
          ? 'Linked Cargo semver results are ambiguous; no unique match was made.'
          : results.some((result) => result.status === 'passing_check')
            ? 'Cargo semver checks passed for linked public items; unrelated checks may also be present.'
            : 'Cargo semver evidence is available, but no linked compatibility failure was found.';
  return { card: message, summary: message, findings: results };
}
