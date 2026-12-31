/** Offline comparison of caller-normalized restic keep-within guarantees. */
export const RESTIC_RETENTION_DURATION_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const SOURCE_LIMIT = 10000;

export type ResticDurationUnit = 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';
export interface ResticRetentionDurationSource {
  readonly file: string;
  readonly line: number;
}
export interface ResticRetentionDuration {
  readonly value: number;
  readonly unit: ResticDurationUnit;
}
export interface ResticRetentionDurationRequirement {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  /** Caller-provided identity for a reference point aligned across both revisions. */
  readonly referencePoint: string;
  readonly minimum: ResticRetentionDuration;
}
export interface ResticRetentionDurationDeclaration {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly referencePoint: string;
  readonly groupingStatus: 'resolved' | 'unresolved';
  readonly filterScope: 'known' | 'unknown';
  readonly keepWithin: ResticRetentionDuration;
  readonly source: ResticRetentionDurationSource;
}
export interface ResticRetentionDurationRevision {
  readonly inventoryComplete: boolean;
  readonly declarations: readonly ResticRetentionDurationDeclaration[];
}
export interface ResticRetentionDurationInput {
  readonly requirements: readonly ResticRetentionDurationRequirement[];
  readonly before: ResticRetentionDurationRevision;
  readonly after: ResticRetentionDurationRevision;
}
export type ResticRetentionDurationStatus =
  'improved' | 'unchanged' | 'shortened' | 'shortfall' | 'unknown';
export type ResticRetentionDurationUncertaintyReason =
  | 'conflicting-declarations'
  | 'duration-overflow'
  | 'incomplete-before-inventory'
  | 'incomplete-after-inventory'
  | 'missing-before-declaration'
  | 'missing-after-declaration'
  | 'missing-requirement'
  | 'unknown-filter-scope'
  | 'unresolved-grouping-rule'
  | 'unsupported-calendar-unit';
export interface ResticRetentionDurationAssessment {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly referencePoint: string;
  readonly status: ResticRetentionDurationStatus;
  readonly beforeSeconds?: string;
  readonly afterSeconds?: string;
  readonly minimumSeconds?: string;
  readonly uncertaintyReasons: readonly ResticRetentionDurationUncertaintyReason[];
  readonly beforeSources: readonly ResticRetentionDurationSource[];
  readonly afterSources: readonly ResticRetentionDurationSource[];
  readonly evidenceLevel: 'model_inferred';
}
export interface ResticRetentionDurationFinding {
  readonly kind: 'lost' | 'shortened' | 'unknown';
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly referencePoint: string;
  readonly beforeSeconds?: string;
  readonly afterSeconds?: string;
  readonly minimumSeconds?: string;
  readonly uncertaintyReasons: readonly ResticRetentionDurationUncertaintyReason[];
  readonly sources: readonly ResticRetentionDurationSource[];
  readonly summary: string;
  readonly evidenceLevel: 'model_inferred';
}
export interface ResticRetentionDurationReport {
  readonly checkerVersion: typeof RESTIC_RETENTION_DURATION_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly ResticRetentionDurationAssessment[];
  readonly findings: readonly ResticRetentionDurationFinding[];
  readonly limitations: readonly string[];
}

const FACTORS: Readonly<Record<ResticDurationUnit, bigint | undefined>> = Object.freeze({
  second: 1n,
  minute: 60n,
  hour: 3600n,
  day: 86400n,
  week: 604800n,
  month: undefined,
  year: undefined,
});
const LIMITATIONS = Object.freeze([
  'Only explicit keep-within declarations at caller-aligned reference points are compared; snapshot counts and inferred cadence do not prove continuous retention.',
  'Calendar months and years have no fixed duration here and remain uncertain.',
  'No restic command is invoked, no repository or snapshot is accessed, and no restore success is established.',
  'Requirements and resolved grouping identities are caller supplied; outputs are model_inferred configuration observations only.',
]);
function fail(): never {
  throw new Error('invalid normalized input');
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function dense(v: unknown): v is readonly unknown[] {
  return Array.isArray(v) && v.every((_, i) => i in v);
}
function id(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,127}$/.test(v);
}
function unit(v: unknown): v is ResticDurationUnit {
  return (
    v === 'second' ||
    v === 'minute' ||
    v === 'hour' ||
    v === 'day' ||
    v === 'week' ||
    v === 'month' ||
    v === 'year'
  );
}
function source(v: unknown): v is ResticRetentionDurationSource {
  return (
    isRecord(v) &&
    typeof v.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(v.file) &&
    Number.isSafeInteger(v.line) &&
    (v.line as number) >= 1
  );
}
function key(v: {
  repository: string;
  hostId: string;
  groupId: string;
  referencePoint: string;
}): string {
  return JSON.stringify([v.repository, v.hostId, v.groupId, v.referencePoint]);
}
function duration(v: unknown): ResticRetentionDuration {
  if (!isRecord(v) || !Number.isSafeInteger(v.value) || (v.value as number) < 1 || !unit(v.unit))
    fail();
  return { value: v.value as number, unit: v.unit };
}
function seconds(d: ResticRetentionDuration): bigint | undefined {
  const factor = FACTORS[d.unit];
  return factor === undefined ? undefined : BigInt(d.value) * factor;
}
function sortedSources(
  values: readonly ResticRetentionDurationSource[],
): ResticRetentionDurationSource[] {
  return values
    .slice()
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function validIdentity(v: Record<string, unknown>): boolean {
  return id(v.repository) && id(v.hostId) && id(v.groupId) && id(v.referencePoint);
}
function normalizeRevision(v: unknown): {
  complete: boolean;
  entries: Map<string, ResticRetentionDurationDeclaration[]>;
} {
  if (
    !isRecord(v) ||
    typeof v.inventoryComplete !== 'boolean' ||
    !dense(v.declarations) ||
    v.declarations.length > ITEM_LIMIT
  )
    fail();
  let count = 0;
  const entries = new Map<string, ResticRetentionDurationDeclaration[]>();
  for (const raw of v.declarations) {
    if (
      !isRecord(raw) ||
      !validIdentity(raw) ||
      (raw.groupingStatus !== 'resolved' && raw.groupingStatus !== 'unresolved') ||
      (raw.filterScope !== 'known' && raw.filterScope !== 'unknown') ||
      !source(raw.source)
    )
      fail();
    count += 1;
    if (count > SOURCE_LIMIT) fail();
    const item: ResticRetentionDurationDeclaration = {
      repository: raw.repository as string,
      hostId: raw.hostId as string,
      groupId: raw.groupId as string,
      referencePoint: raw.referencePoint as string,
      groupingStatus: raw.groupingStatus,
      filterScope: raw.filterScope,
      keepWithin: duration(raw.keepWithin),
      source: { file: raw.source.file, line: raw.source.line as number },
    };
    const k = key(item);
    const list = entries.get(k);
    if (list) list.push(item);
    else entries.set(k, [item]);
  }
  return { complete: v.inventoryComplete, entries };
}

/** Compare fixed keep-within guarantees across aligned references and explicit minimums. */
export function compareResticRetentionDuration(
  input: ResticRetentionDurationInput,
): ResticRetentionDurationReport {
  if (!isRecord(input) || !dense(input.requirements) || input.requirements.length > ITEM_LIMIT)
    fail();
  const requirements = new Map<string, ResticRetentionDurationRequirement>();
  for (const raw of input.requirements) {
    if (!isRecord(raw) || !validIdentity(raw)) fail();
    const requirement = {
      repository: raw.repository as string,
      hostId: raw.hostId as string,
      groupId: raw.groupId as string,
      referencePoint: raw.referencePoint as string,
      minimum: duration(raw.minimum),
    };
    const k = key(requirement);
    if (requirements.has(k)) fail();
    requirements.set(k, requirement);
  }
  const before = normalizeRevision(input.before);
  const after = normalizeRevision(input.after);
  const allKeys = new Set([
    ...requirements.keys(),
    ...before.entries.keys(),
    ...after.entries.keys(),
  ]);
  const assessments = [...allKeys].sort(compareText).map((k): ResticRetentionDurationAssessment => {
    const requirement = requirements.get(k);
    const b = before.entries.get(k) ?? [];
    const a = after.entries.get(k) ?? [];
    const [repository, hostId, groupId, referencePoint] = JSON.parse(k) as [
      string,
      string,
      string,
      string,
    ];
    const reasons = new Set<ResticRetentionDurationUncertaintyReason>();
    if (!requirement) reasons.add('missing-requirement');
    if (!before.complete) reasons.add('incomplete-before-inventory');
    if (!after.complete) reasons.add('incomplete-after-inventory');
    if (b.length === 0) reasons.add('missing-before-declaration');
    if (a.length === 0 && !after.complete) reasons.add('missing-after-declaration');
    if (requirement && FACTORsNever(requirement.minimum.unit))
      reasons.add('unsupported-calendar-unit');
    for (const d of [...b, ...a]) {
      if (d.groupingStatus === 'unresolved') reasons.add('unresolved-grouping-rule');
      if (d.filterScope === 'unknown') reasons.add('unknown-filter-scope');
      if (FACTORsNever(d.keepWithin.unit)) reasons.add('unsupported-calendar-unit');
    }
    const bs = b.map((d) => seconds(d.keepWithin)).filter((n): n is bigint => n !== undefined);
    const as = a.map((d) => seconds(d.keepWithin)).filter((n): n is bigint => n !== undefined);
    if (new Set(bs.map(String)).size > 1 || new Set(as.map(String)).size > 1)
      reasons.add('conflicting-declarations');
    const bv = new Set(bs.map(String)).size === 1 ? bs[0] : undefined;
    const av = new Set(as.map(String)).size === 1 ? as[0] : undefined;
    const min = requirement ? seconds(requirement.minimum) : undefined;
    if ([bv, av, min].some((n) => n !== undefined && n > BigInt(Number.MAX_SAFE_INTEGER)))
      reasons.add('duration-overflow');
    const sortedReasons = [...reasons].sort(
      compareText,
    ) as ResticRetentionDurationUncertaintyReason[];
    const uncertain =
      sortedReasons.length > 0 ||
      bv === undefined ||
      (av === undefined && !after.complete) ||
      min === undefined;
    const status: ResticRetentionDurationStatus = uncertain
      ? 'unknown'
      : av === undefined || av! < min!
        ? 'shortfall'
        : av! === bv!
          ? 'unchanged'
          : av! < bv!
            ? 'shortened'
            : 'improved';
    return {
      repository,
      hostId,
      groupId,
      referencePoint,
      status,
      ...(bv === undefined || bv > BigInt(Number.MAX_SAFE_INTEGER)
        ? {}
        : { beforeSeconds: String(bv) }),
      ...(av === undefined || av > BigInt(Number.MAX_SAFE_INTEGER)
        ? {}
        : { afterSeconds: String(av) }),
      ...(min === undefined || min > BigInt(Number.MAX_SAFE_INTEGER)
        ? {}
        : { minimumSeconds: String(min) }),
      uncertaintyReasons: sortedReasons,
      beforeSources: sortedSources(b.map((d) => d.source)),
      afterSources: sortedSources(a.map((d) => d.source)),
      evidenceLevel: 'model_inferred',
    };
  });
  const findings: ResticRetentionDurationFinding[] = [];
  for (const item of assessments) {
    const beforeSeconds = item.beforeSeconds === undefined ? undefined : BigInt(item.beforeSeconds);
    const afterSeconds = item.afterSeconds === undefined ? undefined : BigInt(item.afterSeconds);
    const kind =
      item.status === 'unknown'
        ? 'unknown'
        : beforeSeconds !== undefined && afterSeconds === undefined && after.complete
          ? 'lost'
          : beforeSeconds !== undefined &&
              afterSeconds !== undefined &&
              afterSeconds < beforeSeconds
            ? beforeSeconds > 0n && afterSeconds === 0n
              ? 'lost'
              : 'shortened'
            : undefined;
    if (!kind) continue;
    findings.push({
      kind,
      repository: item.repository,
      hostId: item.hostId,
      groupId: item.groupId,
      referencePoint: item.referencePoint,
      ...(item.beforeSeconds === undefined ? {} : { beforeSeconds: item.beforeSeconds }),
      ...(item.afterSeconds === undefined ? {} : { afterSeconds: item.afterSeconds }),
      ...(item.minimumSeconds === undefined ? {} : { minimumSeconds: item.minimumSeconds }),
      uncertaintyReasons: item.uncertaintyReasons,
      sources: sortedSources([...item.beforeSources, ...item.afterSources]),
      summary:
        kind === 'unknown'
          ? `Retention duration comparison is uncertain for ${item.repository}/${item.hostId}/${item.groupId} at ${item.referencePoint}.`
          : `${kind === 'lost' ? 'Guaranteed retention was lost' : 'Guaranteed retention was shortened'} for ${item.repository}/${item.hostId}/${item.groupId} at ${item.referencePoint}.`,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    checkerVersion: RESTIC_RETENTION_DURATION_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    assessments,
    findings,
    limitations: [...LIMITATIONS],
  };
}
function FACTORsNever(value: ResticDurationUnit): boolean {
  return FACTORS[value] === undefined;
}
