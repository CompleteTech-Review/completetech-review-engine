/**
 * Offline RecoveryGuard assessment of caller-normalized restic snapshot retention settings
 * against caller-supplied minimum counts.
 *
 * No restic command is invoked, no snapshots or repositories are accessed, no default
 * retention policy is inferred, and no claims are made about backup or restore success.
 */
export const RESTIC_RETENTION_COVERAGE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const SOURCE_LIMIT = 10000;

export type ResticRetentionPeriod = 'last' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly';

export type ResticGroupingStatus = 'resolved' | 'unresolved';

export type ResticRetentionValue =
  | { readonly kind: 'unlimited' }
  | { readonly kind: 'count'; readonly value: number }
  | { readonly kind: 'unknown' };

export interface ResticRetentionSource {
  readonly file: string;
  readonly line: number;
}

export interface RequiredResticRetention {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly period: ResticRetentionPeriod;
  /** Minimum retained snapshot count for this exact period (safe integer >= 1). */
  readonly minimumCount: number;
}

export interface ResticRetentionDeclaration {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly period: ResticRetentionPeriod;
  readonly groupingStatus: ResticGroupingStatus;
  readonly value: ResticRetentionValue;
  readonly source: ResticRetentionSource;
}

export interface ResticRetentionCoverageInput {
  readonly inventoryComplete: boolean;
  readonly requirements: readonly RequiredResticRetention[];
  readonly declarations: readonly ResticRetentionDeclaration[];
}

export type ResticRetentionStatus =
  'unlimited' | 'sufficient' | 'shortfall' | 'missing' | 'unknown';

export type ResticRetentionUncertaintyReason =
  | 'incomplete-inventory'
  | 'missing-declaration'
  | 'missing-requirement'
  | 'unresolved-grouping-rule'
  | 'unknown-retention-value'
  | 'conflicting-declarations';

export interface ResticRetentionAssessment {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly period: ResticRetentionPeriod;
  readonly status: ResticRetentionStatus;
  readonly retentionKind?: 'unlimited' | 'count';
  readonly declaredCount?: number;
  readonly minimumCount?: number;
  readonly sources: readonly ResticRetentionSource[];
  readonly uncertaintyReasons: readonly ResticRetentionUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export type ResticRetentionFindingKind = 'shortfall' | 'missing' | 'unknown';

export interface ResticRetentionFinding {
  readonly kind: ResticRetentionFindingKind;
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly period: ResticRetentionPeriod;
  readonly minimumCount?: number;
  readonly declaredCount?: number;
  readonly uncertaintyReasons: readonly ResticRetentionUncertaintyReason[];
  readonly sources: readonly ResticRetentionSource[];
  readonly summary: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticRetentionCoverageReport {
  readonly checkerVersion: typeof RESTIC_RETENTION_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly assessments: readonly ResticRetentionAssessment[];
  readonly findings: readonly ResticRetentionFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS: readonly string[] = Object.freeze([
  'Declared restic snapshot retention settings do not demonstrate backup execution, snapshot existence, integrity, or restore success.',
  'Requirements, repository identities, host identities, and backup groups are independently supplied; no default retention policy is inferred.',
  'Overlapping retention periods are compared independently and never summed; one backup group is never assumed to protect another.',
  'No restic command is invoked, no snapshot or repository is accessed, and no restore drill or live check is performed.',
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
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
  }
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,127}$/.test(value);
}

function isPeriod(value: unknown): value is ResticRetentionPeriod {
  return (
    value === 'last' ||
    value === 'hourly' ||
    value === 'daily' ||
    value === 'weekly' ||
    value === 'monthly' ||
    value === 'yearly'
  );
}

function isGroupingStatus(value: unknown): value is ResticGroupingStatus {
  return value === 'resolved' || value === 'unresolved';
}

function isSource(value: unknown): value is ResticRetentionSource {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 1
  );
}

function normalizeValue(value: unknown): ResticRetentionValue {
  if (!isRecord(value)) fail();
  if (value.kind === 'unlimited') return { kind: 'unlimited' };
  if (value.kind === 'unknown') return { kind: 'unknown' };
  if (value.kind === 'count' && Number.isSafeInteger(value.value) && (value.value as number) >= 0) {
    return { kind: 'count', value: value.value as number };
  }
  fail();
}

function scopeKey(
  repository: string,
  hostId: string,
  groupId: string,
  period: ResticRetentionPeriod,
): string {
  return JSON.stringify([repository, hostId, groupId, period]);
}

function valueSignature(value: ResticRetentionValue): string | undefined {
  if (value.kind === 'unlimited') return 'unlimited';
  if (value.kind === 'count') return `count:${value.value}`;
  return undefined;
}

function buildFindingSummary(assessment: ResticRetentionAssessment): string {
  if (assessment.status === 'shortfall') {
    return `Declared ${assessment.period} retention (${assessment.declaredCount}) is below required minimum (${assessment.minimumCount}) for repository ${assessment.repository}, host ${assessment.hostId}, group ${assessment.groupId}.`;
  }
  if (assessment.status === 'missing') {
    return `Required ${assessment.period} retention (minimum ${assessment.minimumCount}) is missing from complete policy for repository ${assessment.repository}, host ${assessment.hostId}, group ${assessment.groupId}.`;
  }
  const reasons = assessment.uncertaintyReasons.join(', ');
  return `Retention policy for ${assessment.period} in repository ${assessment.repository}, host ${assessment.hostId}, group ${assessment.groupId} is unknown (${reasons}).`;
}

interface NormalizedDeclaration {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly period: ResticRetentionPeriod;
  readonly groupingStatus: ResticGroupingStatus;
  readonly value: ResticRetentionValue;
  readonly source: ResticRetentionSource;
}

/**
 * Compares normalized restic retention declarations against explicit caller-supplied
 * requirements within matching `(repository, hostId, groupId, period)` scopes.
 */
export function reviewResticRetentionCoverage(
  input: ResticRetentionCoverageInput,
): ResticRetentionCoverageReport {
  if (!isRecord(input) || typeof input.inventoryComplete !== 'boolean') fail();
  if (!isDenseArray(input.requirements) || !isDenseArray(input.declarations)) fail();
  if (input.requirements.length > ITEM_LIMIT || input.declarations.length > ITEM_LIMIT) fail();

  const requirements = new Map<string, RequiredResticRetention>();
  for (const item of input.requirements) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.hostId) ||
      !isIdentifier(item.groupId) ||
      !isPeriod(item.period) ||
      !Number.isSafeInteger(item.minimumCount) ||
      (item.minimumCount as number) < 1
    ) {
      fail();
    }
    const key = scopeKey(item.repository, item.hostId, item.groupId, item.period);
    if (requirements.has(key)) fail();
    requirements.set(key, {
      repository: item.repository,
      hostId: item.hostId,
      groupId: item.groupId,
      period: item.period,
      minimumCount: item.minimumCount as number,
    });
  }

  let sourceCount = 0;
  const declarations = new Map<string, NormalizedDeclaration[]>();
  for (const item of input.declarations) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.hostId) ||
      !isIdentifier(item.groupId) ||
      !isPeriod(item.period) ||
      !isGroupingStatus(item.groupingStatus) ||
      !isSource(item.source)
    ) {
      fail();
    }
    sourceCount += 1;
    if (sourceCount > SOURCE_LIMIT) fail();
    const normalized: NormalizedDeclaration = {
      repository: item.repository,
      hostId: item.hostId,
      groupId: item.groupId,
      period: item.period,
      groupingStatus: item.groupingStatus,
      value: normalizeValue(item.value),
      source: { file: item.source.file, line: item.source.line },
    };
    const key = scopeKey(item.repository, item.hostId, item.groupId, item.period);
    const bucket = declarations.get(key);
    if (bucket) bucket.push(normalized);
    else declarations.set(key, [normalized]);
  }

  const allKeys = new Set([...requirements.keys(), ...declarations.keys()]);
  const assessments: ResticRetentionAssessment[] = [...allKeys].sort(compareText).map((key) => {
    const requirement = requirements.get(key);
    const entries = declarations.get(key) ?? [];
    const base = requirement ?? entries[0]!;
    const reasons = new Set<ResticRetentionUncertaintyReason>();

    if (!input.inventoryComplete) reasons.add('incomplete-inventory');
    if (!requirement) reasons.add('missing-requirement');
    if (entries.length === 0) reasons.add('missing-declaration');
    if (entries.some((entry) => entry.groupingStatus === 'unresolved')) {
      reasons.add('unresolved-grouping-rule');
    }
    if (entries.some((entry) => entry.value.kind === 'unknown')) {
      reasons.add('unknown-retention-value');
    }

    const signatures = new Set<string>();
    for (const entry of entries) {
      const sig = valueSignature(entry.value);
      if (sig !== undefined) signatures.add(sig);
    }
    if (signatures.size > 1) reasons.add('conflicting-declarations');

    const sources = entries
      .map((entry) => entry.source)
      .sort((a, b) => compareText(a.file, b.file) || a.line - b.line);

    const agreedSignature = signatures.size === 1 ? [...signatures][0] : undefined;
    const retentionKind: 'unlimited' | 'count' | undefined =
      agreedSignature === undefined
        ? undefined
        : agreedSignature === 'unlimited'
          ? 'unlimited'
          : 'count';
    const declaredCount =
      agreedSignature !== undefined && agreedSignature.startsWith('count:')
        ? Number(agreedSignature.slice('count:'.length))
        : undefined;

    if (entries.length === 0 && input.inventoryComplete && requirement) {
      return {
        repository: base.repository,
        hostId: base.hostId,
        groupId: base.groupId,
        period: base.period,
        status: 'missing',
        minimumCount: requirement.minimumCount,
        sources,
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      };
    }

    const sortedReasons = [...reasons].sort(compareText);
    const status: ResticRetentionStatus =
      sortedReasons.length > 0 || retentionKind === undefined || !requirement
        ? 'unknown'
        : retentionKind === 'unlimited'
          ? 'unlimited'
          : declaredCount! < requirement.minimumCount
            ? 'shortfall'
            : 'sufficient';

    return {
      repository: base.repository,
      hostId: base.hostId,
      groupId: base.groupId,
      period: base.period,
      status,
      ...(retentionKind === undefined ? {} : { retentionKind }),
      ...(declaredCount === undefined ? {} : { declaredCount }),
      ...(requirement === undefined ? {} : { minimumCount: requirement.minimumCount }),
      sources,
      uncertaintyReasons: sortedReasons,
      evidenceLevel: 'model_inferred',
    };
  });

  const findings: ResticRetentionFinding[] = assessments
    .filter(
      (
        assessment,
      ): assessment is ResticRetentionAssessment & {
        readonly status: ResticRetentionFindingKind;
      } =>
        assessment.status === 'shortfall' ||
        assessment.status === 'missing' ||
        assessment.status === 'unknown',
    )
    .map((assessment) => ({
      kind: assessment.status,
      repository: assessment.repository,
      hostId: assessment.hostId,
      groupId: assessment.groupId,
      period: assessment.period,
      ...(assessment.minimumCount === undefined ? {} : { minimumCount: assessment.minimumCount }),
      ...(assessment.declaredCount === undefined
        ? {}
        : { declaredCount: assessment.declaredCount }),
      uncertaintyReasons: [...assessment.uncertaintyReasons],
      sources: assessment.sources.map((source) => ({ file: source.file, line: source.line })),
      summary: buildFindingSummary(assessment),
      evidenceLevel: 'model_inferred',
    }));

  return {
    checkerVersion: RESTIC_RETENTION_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    assessments,
    findings,
    limitations: [...LIMITATIONS],
  };
}
