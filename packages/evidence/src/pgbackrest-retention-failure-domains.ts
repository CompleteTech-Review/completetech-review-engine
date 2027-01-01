/**
 * Offline RecoveryGuard evaluation of pgBackRest retention independence across
 * caller-supplied failure domains. Describes supplied configuration only; it
 * does not access repositories, assume topology, or establish recoverability.
 */
import {
  reviewBackupRetention,
  type PgBackRestRetentionDeclaration,
  type RecoveryRetentionRequirement,
  type RetentionAssessmentStatus,
  type RetentionKind,
  type RetentionSourceRef,
  type RetentionTimeUnit,
  type RetentionUncertaintyReason,
} from './backup-retention-review.js';

export const PGBACKREST_RETENTION_FAILURE_DOMAINS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const SOURCE_LIMIT = 10000;

export interface StanzaFailureDomainObjective {
  readonly stanza: string;
  readonly kind: RetentionKind;
  readonly quantity: number;
  /** Required for time retention and forbidden for full-count retention. */
  readonly unit?: RetentionTimeUnit;
  /** Explicit minimum number of distinct failure domains that must qualify. */
  readonly minDistinctDomains: number;
}

export interface RepositoryFailureDomainBinding {
  readonly stanza: string;
  readonly repository: string;
  /** Caller-supplied failure-domain identifier. */
  readonly domain: string;
  readonly source?: RetentionSourceRef;
}

export interface PgBackRestRetentionFailureDomainInput {
  readonly inventoryComplete: boolean;
  readonly objectives: readonly StanzaFailureDomainObjective[];
  readonly bindings: readonly RepositoryFailureDomainBinding[];
  readonly declarations: readonly PgBackRestRetentionDeclaration[];
}

export type FailureDomainPlacementStatus = 'known' | 'unknown';

export type FailureDomainUncertaintyReason =
  RetentionUncertaintyReason | 'missing-domain-binding' | 'conflicting-domain-bindings';

export interface RepositoryFailureDomainEvaluation {
  readonly repository: string;
  readonly retentionStatus: RetentionAssessmentStatus;
  readonly placementStatus: FailureDomainPlacementStatus;
  readonly domain?: string;
  readonly declaredQuantity?: number;
  readonly requiredQuantity?: number;
  readonly unit?: RetentionTimeUnit;
  readonly sources: readonly RetentionSourceRef[];
  readonly uncertaintyReasons: readonly FailureDomainUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface StanzaFailureDomainAssessment {
  readonly stanza: string;
  readonly kind: RetentionKind;
  readonly status: RetentionAssessmentStatus;
  readonly requiredQuantity: number;
  readonly unit?: RetentionTimeUnit;
  readonly minDistinctDomains: number;
  readonly qualifyingDomains: readonly string[];
  readonly qualifyingDomainCount: number;
  readonly maxPossibleDistinctDomains: number;
  readonly repositories: readonly RepositoryFailureDomainEvaluation[];
  readonly sources: readonly RetentionSourceRef[];
  readonly uncertaintyReasons: readonly FailureDomainUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface PgBackRestRetentionFailureDomainReport {
  readonly checkerVersion: typeof PGBACKREST_RETENTION_FAILURE_DOMAINS_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly assessments: readonly StanzaFailureDomainAssessment[];
  readonly limitations: readonly string[];
}

export interface PgBackRestRetentionFailureDomainChangesInput {
  readonly before: PgBackRestRetentionFailureDomainInput;
  readonly after: PgBackRestRetentionFailureDomainInput;
}

export interface StanzaFailureDomainChange {
  readonly before: StanzaFailureDomainAssessment;
  readonly after: StanzaFailureDomainAssessment;
}

export interface PgBackRestRetentionFailureDomainChangesReport {
  readonly checkerVersion: typeof PGBACKREST_RETENTION_FAILURE_DOMAINS_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly lostIndependence: readonly StanzaFailureDomainChange[];
  readonly persistentShortfalls: readonly StanzaFailureDomainChange[];
  readonly recoveredIndependence: readonly StanzaFailureDomainChange[];
  readonly newlyUnknown: readonly StanzaFailureDomainChange[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Failure-domain bindings are caller-supplied; no topology, provider hierarchy, or independence is inferred or verified.',
  'Declared pgBackRest retention does not demonstrate backup success, restore success, or RPO compliance.',
  'No repository is accessed and no retention objectives or defaults are chosen.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isKind(value: unknown): value is RetentionKind {
  return value === 'full-count' || value === 'time';
}

function isUnit(value: unknown): value is RetentionTimeUnit {
  return value === 'hour' || value === 'day' || value === 'week';
}

function isSourceRef(value: unknown): value is RetentionSourceRef {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 1
  );
}

function scale(unit: RetentionTimeUnit | undefined, kind: RetentionKind): number | undefined {
  if (kind === 'full-count') return unit === undefined ? 1 : undefined;
  if (unit === 'hour') return 1;
  if (unit === 'day') return 24;
  if (unit === 'week') return 168;
  return undefined;
}

function objectiveKey(stanza: string, kind: RetentionKind): string {
  return JSON.stringify([stanza, kind]);
}

function repoKey(stanza: string, repository: string): string {
  return JSON.stringify([stanza, repository]);
}

function assessmentKey(stanza: string, repository: string, kind: RetentionKind): string {
  return JSON.stringify([stanza, repository, kind]);
}

function uniqueSortedSources(sources: readonly RetentionSourceRef[]): RetentionSourceRef[] {
  const seen = new Set<string>();
  const result: RetentionSourceRef[] = [];
  for (const source of sources) {
    const key = `${source.file}:${source.line}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push({ file: source.file, line: source.line });
    }
  }
  return result.sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
}

function objectiveSignature(input: PgBackRestRetentionFailureDomainInput): string[] {
  return input.objectives
    .map((item) =>
      JSON.stringify([
        item.stanza,
        item.kind,
        item.quantity,
        item.unit ?? null,
        item.minDistinctDomains,
      ]),
    )
    .sort(compareText);
}

/**
 * Evaluate whether each stanza meets its explicit minimum distinct failure-domain
 * count using `reviewBackupRetention` and caller-supplied domain bindings.
 */
export function reviewPgBackRestRetentionFailureDomains(
  input: PgBackRestRetentionFailureDomainInput,
): PgBackRestRetentionFailureDomainReport {
  if (!isRecord(input) || typeof input.inventoryComplete !== 'boolean') fail();
  if (
    !isDenseArray(input.objectives) ||
    !isDenseArray(input.bindings) ||
    !isDenseArray(input.declarations)
  ) {
    fail();
  }
  if (
    input.objectives.length > ITEM_LIMIT ||
    input.bindings.length > ITEM_LIMIT ||
    input.declarations.length > ITEM_LIMIT
  ) {
    fail();
  }

  const objectives = new Map<string, StanzaFailureDomainObjective>();
  for (const item of input.objectives) {
    if (!isRecord(item) || !isId(item.stanza) || !isKind(item.kind)) fail();
    if (!Number.isSafeInteger(item.quantity) || (item.quantity as number) < 1) fail();
    if (!Number.isSafeInteger(item.minDistinctDomains) || (item.minDistinctDomains as number) < 1) {
      fail();
    }
    if (item.kind === 'time' ? !isUnit(item.unit) : item.unit !== undefined) fail();
    const key = objectiveKey(item.stanza, item.kind);
    if (objectives.has(key)) fail();
    objectives.set(key, item as unknown as StanzaFailureDomainObjective);
  }

  let sourceCount = 0;
  const bindingsByRepo = new Map<string, { domains: Set<string>; sources: RetentionSourceRef[] }>();
  const reposByStanza = new Map<string, Set<string>>();

  const addRepoToStanza = (stanza: string, repository: string) => {
    let set = reposByStanza.get(stanza);
    if (!set) {
      set = new Set<string>();
      reposByStanza.set(stanza, set);
    }
    set.add(repository);
  };

  for (const item of input.bindings) {
    if (!isRecord(item) || !isId(item.stanza) || !isId(item.repository) || !isId(item.domain)) {
      fail();
    }
    if (item.source !== undefined) {
      if (!isSourceRef(item.source)) fail();
      sourceCount += 1;
      if (sourceCount > SOURCE_LIMIT) fail();
    }
    addRepoToStanza(item.stanza, item.repository);
    const key = repoKey(item.stanza, item.repository);
    let entry = bindingsByRepo.get(key);
    if (!entry) {
      entry = { domains: new Set<string>(), sources: [] };
      bindingsByRepo.set(key, entry);
    }
    entry.domains.add(item.domain);
    if (item.source !== undefined) {
      entry.sources.push({ file: item.source.file, line: item.source.line });
    }
  }

  for (const item of input.declarations) {
    if (!isRecord(item) || !isId(item.stanza) || !isId(item.repository) || !isKind(item.kind)) {
      fail();
    }
    addRepoToStanza(item.stanza, item.repository);
  }

  const requirements: RecoveryRetentionRequirement[] = [];
  for (const obj of objectives.values()) {
    const repos = reposByStanza.get(obj.stanza);
    if (!repos) continue;
    for (const repository of [...repos].sort(compareText)) {
      requirements.push({
        stanza: obj.stanza,
        repository,
        kind: obj.kind,
        quantity: obj.quantity,
        ...(obj.unit ? { unit: obj.unit } : {}),
      });
    }
  }
  if (requirements.length > ITEM_LIMIT) fail();

  const retentionReport = reviewBackupRetention({
    inventoryComplete: input.inventoryComplete,
    requirements,
    declarations: input.declarations,
  });

  const retentionByKey = new Map(
    retentionReport.assessments.map((assessment) => [
      assessmentKey(assessment.stanza, assessment.repository, assessment.kind),
      assessment,
    ]),
  );

  const assessments: StanzaFailureDomainAssessment[] = [...objectives.keys()]
    .sort(compareText)
    .map((key) => {
      const obj = objectives.get(key)!;
      const requiredQuantity = obj.quantity * scale(obj.unit, obj.kind)!;
      const repos = [...(reposByStanza.get(obj.stanza) ?? [])].sort(compareText);

      const qualifyingDomains = new Set<string>();
      const potentialKnownDomains = new Set<string>();
      let potentialUnknownPlacementRepos = 0;
      const allSources: RetentionSourceRef[] = [];
      const allReasons = new Set<FailureDomainUncertaintyReason>();
      const repositories: RepositoryFailureDomainEvaluation[] = [];

      if (!input.inventoryComplete) {
        allReasons.add('incomplete-inventory');
      }

      for (const repository of repos) {
        const retention = retentionByKey.get(assessmentKey(obj.stanza, repository, obj.kind));
        const binding = bindingsByRepo.get(repoKey(obj.stanza, repository));
        const reasons = new Set<FailureDomainUncertaintyReason>(
          retention?.uncertaintyReasons ?? [],
        );

        let placementStatus: FailureDomainPlacementStatus = 'unknown';
        let domain: string | undefined;
        if (!binding || binding.domains.size === 0) {
          reasons.add('missing-domain-binding');
        } else if (binding.domains.size > 1) {
          reasons.add('conflicting-domain-bindings');
        } else {
          placementStatus = 'known';
          domain = [...binding.domains][0];
        }

        const repoSources = uniqueSortedSources([
          ...(retention?.sources ?? []),
          ...(binding?.sources ?? []),
        ]);
        allSources.push(...repoSources);

        const retentionStatus: RetentionAssessmentStatus = retention?.status ?? 'unknown';
        const sortedRepoReasons = [...reasons].sort(compareText);
        for (const reason of sortedRepoReasons) allReasons.add(reason);

        if (retentionStatus === 'sufficient' && placementStatus === 'known' && domain) {
          qualifyingDomains.add(domain);
        } else if (retentionStatus !== 'shortfall') {
          if (placementStatus === 'known' && domain) {
            if (!qualifyingDomains.has(domain)) {
              potentialKnownDomains.add(domain);
            }
          } else {
            potentialUnknownPlacementRepos += 1;
          }
        }

        repositories.push({
          repository,
          retentionStatus,
          placementStatus,
          ...(domain === undefined ? {} : { domain }),
          ...(retention?.declaredQuantity === undefined
            ? {}
            : { declaredQuantity: retention.declaredQuantity }),
          requiredQuantity,
          ...(obj.kind === 'time' ? { unit: 'hour' as const } : {}),
          sources: repoSources,
          uncertaintyReasons: sortedRepoReasons,
          evidenceLevel: 'model_inferred',
        });
      }

      // Remove any domain already proven sufficient from potential extra domains.
      for (const domain of qualifyingDomains) {
        potentialKnownDomains.delete(domain);
      }

      const qualifyingDomainList = [...qualifyingDomains].sort(compareText);
      const maxPossibleDistinctDomains =
        qualifyingDomainList.length + potentialKnownDomains.size + potentialUnknownPlacementRepos;

      let status: RetentionAssessmentStatus;
      if (qualifyingDomainList.length >= obj.minDistinctDomains) {
        status = 'sufficient';
      } else if (input.inventoryComplete && maxPossibleDistinctDomains < obj.minDistinctDomains) {
        status = 'shortfall';
      } else {
        status = 'unknown';
      }

      return {
        stanza: obj.stanza,
        kind: obj.kind,
        status,
        requiredQuantity,
        ...(obj.kind === 'time' ? { unit: 'hour' as const } : {}),
        minDistinctDomains: obj.minDistinctDomains,
        qualifyingDomains: qualifyingDomainList,
        qualifyingDomainCount: qualifyingDomainList.length,
        maxPossibleDistinctDomains,
        repositories,
        sources: uniqueSortedSources(allSources),
        uncertaintyReasons: [...allReasons].sort(compareText),
        evidenceLevel: 'model_inferred',
      };
    });

  return {
    checkerVersion: PGBACKREST_RETENTION_FAILURE_DOMAINS_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    assessments,
    limitations: [...LIMITATIONS],
  };
}

/**
 * Compare failure-domain retention independence across base and head revisions
 * against the same explicit stanza objectives.
 */
export function comparePgBackRestRetentionFailureDomains(
  input: PgBackRestRetentionFailureDomainChangesInput,
): PgBackRestRetentionFailureDomainChangesReport {
  if (!isRecord(input) || !input.before || !input.after) fail();
  const before = reviewPgBackRestRetentionFailureDomains(input.before);
  const after = reviewPgBackRestRetentionFailureDomains(input.after);

  const beforeObjectives = objectiveSignature(input.before);
  const afterObjectives = objectiveSignature(input.after);
  if (
    beforeObjectives.length !== afterObjectives.length ||
    beforeObjectives.some((item, index) => item !== afterObjectives[index])
  ) {
    fail();
  }

  const beforeByKey = new Map(
    before.assessments.map((assessment) => [
      objectiveKey(assessment.stanza, assessment.kind),
      assessment,
    ]),
  );
  const afterByKey = new Map(
    after.assessments.map((assessment) => [
      objectiveKey(assessment.stanza, assessment.kind),
      assessment,
    ]),
  );

  const lostIndependence: StanzaFailureDomainChange[] = [];
  const persistentShortfalls: StanzaFailureDomainChange[] = [];
  const recoveredIndependence: StanzaFailureDomainChange[] = [];
  const newlyUnknown: StanzaFailureDomainChange[] = [];

  for (const signature of beforeObjectives) {
    const [stanza, kind] = JSON.parse(signature) as [string, RetentionKind];
    const key = objectiveKey(stanza, kind);
    const previous = beforeByKey.get(key);
    const current = afterByKey.get(key);
    if (!previous || !current) fail();
    const change: StanzaFailureDomainChange = { before: previous, after: current };
    if (current.status === 'shortfall') {
      if (previous.status === 'shortfall') persistentShortfalls.push(change);
      else lostIndependence.push(change);
    } else if (previous.status === 'shortfall' && current.status === 'sufficient') {
      recoveredIndependence.push(change);
    } else if (previous.status !== 'unknown' && current.status === 'unknown') {
      newlyUnknown.push(change);
    }
  }

  return {
    checkerVersion: PGBACKREST_RETENTION_FAILURE_DOMAINS_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    lostIndependence,
    persistentShortfalls,
    recoveredIndependence,
    newlyUnknown,
    limitations: [...LIMITATIONS],
  };
}
