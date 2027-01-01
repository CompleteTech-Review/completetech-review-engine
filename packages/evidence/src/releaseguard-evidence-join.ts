import {
  evaluateCargoSemverEvidence,
  type CargoSemverFinding,
  type CargoSemverFindingLink,
  type CargoSemverReport,
} from './cargo-semver-evidence.js';
import {
  evaluateReleaseGuardCi,
  type ReleaseGuardCiReport,
  type ReleaseGuardScope,
  type ReleaseGuardTestIdentity,
} from './releaseguard-ci.js';
import { NormalizationError } from './sarif.js';

export type ReleaseGuardEvidenceLevel =
  'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';

const EVIDENCE_LEVEL_RANK: Record<ReleaseGuardEvidenceLevel, number> = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
};

const VALID_LEVELS = new Set<string>(Object.keys(EVIDENCE_LEVEL_RANK));

const isValidIdentity = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim() === value;

const isValidScope = (scope: ReleaseGuardScope): boolean =>
  Boolean(scope) &&
  Number.isSafeInteger(scope.installationId) &&
  scope.installationId > 0 &&
  Number.isSafeInteger(scope.repositoryId) &&
  scope.repositoryId > 0 &&
  typeof scope.headSha === 'string' &&
  /^[a-f0-9]{40}$/.test(scope.headSha);

const strongerLevel = (
  a: ReleaseGuardEvidenceLevel,
  b: ReleaseGuardEvidenceLevel,
): ReleaseGuardEvidenceLevel => (EVIDENCE_LEVEL_RANK[a] >= EVIDENCE_LEVEL_RANK[b] ? a : b);

export interface ReleaseGuardRosterFinding {
  readonly id: string;
  readonly evidenceLevel: ReleaseGuardEvidenceLevel;
}

/** Explicit caller-provided link between a roster finding ID and a JUnit test identity. */
export interface ReleaseGuardCiFindingLink {
  readonly findingId: string;
  readonly test: ReleaseGuardTestIdentity;
}

/** Explicit caller-provided link between a roster finding ID and a Cargo public item identity. */
export interface ReleaseGuardCargoFindingLink {
  readonly findingId: string;
  readonly crateName: string;
  readonly crateVersion: string;
  readonly publicItem: string;
}

export interface ReleaseGuardEvidenceJoinInput {
  readonly scope: ReleaseGuardScope;
  readonly findings: readonly ReleaseGuardRosterFinding[];
  readonly ci: {
    readonly complete: boolean;
    readonly reports: readonly ReleaseGuardCiReport[];
    readonly links: readonly ReleaseGuardCiFindingLink[];
  };
  readonly cargo: {
    readonly complete: boolean;
    readonly reports: readonly CargoSemverReport[];
    readonly links: readonly ReleaseGuardCargoFindingLink[];
    readonly authorizedLinks: readonly CargoSemverFindingLink[];
    /** IDs whose test reproduction was independently established by the caller. */
    readonly independentlyReproducedFindingIds?: readonly string[];
  };
}

export type ReleaseGuardCargoJoinedStatus =
  | 'matching_failure'
  | 'passing_check'
  | 'ambiguous'
  | 'unrelated_checks'
  | 'incomplete'
  | 'absent'
  | 'unlinked';

export interface ReleaseGuardJoinedFindingResult {
  readonly id: string;
  readonly evidenceLevel: ReleaseGuardEvidenceLevel;
  readonly ci: {
    readonly complete: boolean;
    readonly linked: boolean;
    readonly evidenceLevel: ReleaseGuardEvidenceLevel;
    readonly matches: readonly {
      readonly reportIndex: number;
      readonly testIndex: number;
    }[];
  };
  readonly cargo: {
    readonly complete: boolean;
    readonly linked: boolean;
    readonly evidenceLevel: ReleaseGuardEvidenceLevel;
    readonly status: ReleaseGuardCargoJoinedStatus;
    readonly matches: readonly {
      readonly reportIndex: number;
      readonly observationIndex: number;
    }[];
  };
}

export interface ReleaseGuardEvidenceJoinResult {
  readonly card: string;
  readonly summary: string;
  readonly sources: {
    readonly ci: {
      readonly complete: boolean;
      readonly reportCount: number;
      readonly card: string;
      readonly summary: string;
    };
    readonly cargo: {
      readonly complete: boolean;
      readonly reportCount: number;
      readonly card: string;
      readonly summary: string;
    };
  };
  readonly findings: readonly ReleaseGuardJoinedFindingResult[];
}

/**
 * Offline joined assessment for ReleaseGuard findings associated with both
 * JUnit migration/compatibility tests and Tier 1 cargo-semver-checks observations.
 *
 * Delegates validation and evaluation to `evaluateReleaseGuardCi` and
 * `evaluateCargoSemverEvidence` under one shared scope and maps results back
 * strictly by explicit finding ID rather than array position.
 */
export function evaluateReleaseGuardEvidenceJoin(
  input: ReleaseGuardEvidenceJoinInput,
): ReleaseGuardEvidenceJoinResult {
  if (
    !input ||
    !isValidScope(input.scope) ||
    !Array.isArray(input.findings) ||
    input.findings.length > 2000 ||
    !input.ci ||
    typeof input.ci.complete !== 'boolean' ||
    !Array.isArray(input.ci.reports) ||
    !Array.isArray(input.ci.links) ||
    input.ci.links.length > 2000 ||
    !input.cargo ||
    typeof input.cargo.complete !== 'boolean' ||
    !Array.isArray(input.cargo.reports) ||
    !Array.isArray(input.cargo.links) ||
    input.cargo.links.length > 2000 ||
    !Array.isArray(input.cargo.authorizedLinks) ||
    input.cargo.authorizedLinks.length > 10000
  )
    throw new NormalizationError('invalid_input');

  const rosterById = new Map<string, ReleaseGuardRosterFinding>();
  for (const finding of input.findings) {
    if (
      !finding ||
      !isValidIdentity(finding.id) ||
      rosterById.has(finding.id) ||
      !VALID_LEVELS.has(finding.evidenceLevel)
    )
      throw new NormalizationError('invalid_input');
    rosterById.set(finding.id, finding);
  }

  const ciIds = new Set<string>();
  const ciFindingInputs = input.ci.links.map((link) => {
    if (!link || !isValidIdentity(link.findingId) || !rosterById.has(link.findingId))
      throw new NormalizationError('invalid_input');
    if (ciIds.has(link.findingId)) throw new NormalizationError('invalid_input');
    ciIds.add(link.findingId);
    const roster = rosterById.get(link.findingId)!;
    return {
      evidenceLevel: roster.evidenceLevel,
      test: link.test,
    };
  });

  const cargoIds = new Set<string>();
  const cargoFindingInputs: CargoSemverFinding[] = input.cargo.links.map((link) => {
    if (!link || !isValidIdentity(link.findingId) || !rosterById.has(link.findingId))
      throw new NormalizationError('invalid_input');
    if (cargoIds.has(link.findingId)) throw new NormalizationError('invalid_input');
    cargoIds.add(link.findingId);
    const roster = rosterById.get(link.findingId)!;
    return {
      id: link.findingId,
      evidenceLevel: roster.evidenceLevel,
      crateName: link.crateName,
      crateVersion: link.crateVersion,
      publicItem: link.publicItem,
    };
  });

  for (const link of input.cargo.authorizedLinks) {
    if (!link || !rosterById.has(link.findingId)) throw new NormalizationError('invalid_input');
  }

  if (input.cargo.independentlyReproducedFindingIds !== undefined) {
    if (!Array.isArray(input.cargo.independentlyReproducedFindingIds))
      throw new NormalizationError('invalid_input');
    for (const id of input.cargo.independentlyReproducedFindingIds) {
      if (!rosterById.has(id)) throw new NormalizationError('invalid_input');
    }
  }

  const ciResult = evaluateReleaseGuardCi({
    scope: input.scope,
    complete: input.ci.complete,
    reports: input.ci.reports,
    findings: ciFindingInputs,
  });

  const cargoResult = evaluateCargoSemverEvidence({
    scope: input.scope,
    complete: input.cargo.complete,
    reports: input.cargo.reports,
    findings: cargoFindingInputs,
    authorizedLinks: input.cargo.authorizedLinks,
    ...(input.cargo.independentlyReproducedFindingIds !== undefined
      ? { independentlyReproducedFindingIds: input.cargo.independentlyReproducedFindingIds }
      : {}),
  });

  const ciById = new Map<string, (typeof ciResult.findings)[number]>();
  input.ci.links.forEach((link, index) => {
    ciById.set(link.findingId, ciResult.findings[index]!);
  });

  const cargoById = new Map<string, (typeof cargoResult.findings)[number]>();
  cargoFindingInputs.forEach((finding, index) => {
    cargoById.set(finding.id, cargoResult.findings[index]!);
  });

  const findings: ReleaseGuardJoinedFindingResult[] = input.findings.map((finding) => {
    const ciEntry = ciById.get(finding.id);
    const cargoEntry = cargoById.get(finding.id);

    const ciLevel = ciEntry ? ciEntry.evidenceLevel : finding.evidenceLevel;
    const cargoLevel = cargoEntry ? cargoEntry.evidenceLevel : finding.evidenceLevel;

    return {
      id: finding.id,
      evidenceLevel: strongerLevel(finding.evidenceLevel, strongerLevel(ciLevel, cargoLevel)),
      ci: {
        complete: input.ci.complete,
        linked: ciEntry !== undefined,
        evidenceLevel: ciLevel,
        matches: ciEntry ? ciEntry.matches : [],
      },
      cargo: {
        complete: input.cargo.complete,
        linked: cargoEntry !== undefined,
        evidenceLevel: cargoLevel,
        status: cargoEntry ? cargoEntry.status : 'unlinked',
        matches: cargoEntry ? cargoEntry.matches : [],
      },
    };
  });

  const message =
    !input.ci.complete && !input.cargo.complete
      ? 'ReleaseGuard CI and Cargo semver evidence inventories are incomplete; availability is unknown.'
      : input.ci.complete &&
          input.cargo.complete &&
          input.ci.reports.length === 0 &&
          input.cargo.reports.length === 0
        ? 'No ReleaseGuard CI or Cargo semver evidence is available.'
        : `${ciResult.card} ${cargoResult.card}`;

  return {
    card: message,
    summary: message,
    sources: {
      ci: {
        complete: input.ci.complete,
        reportCount: input.ci.reports.length,
        card: ciResult.card,
        summary: ciResult.summary,
      },
      cargo: {
        complete: input.cargo.complete,
        reportCount: input.cargo.reports.length,
        card: cargoResult.card,
        summary: cargoResult.summary,
      },
    },
    findings,
  };
}
