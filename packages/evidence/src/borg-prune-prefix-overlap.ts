/** Offline comparison of literal Borg prune prefixes and normalized archive ownership. */
export const BORG_PRUNE_PREFIX_OVERLAP_VERSION = '1.0.0';

const ITEM_LIMIT = 10000;
const COUNT_CAP = 10000;

export interface BorgPrunePrefixArchive {
  readonly repositoryId: string;
  readonly archiveName: string;
  readonly ownerJobIds: readonly string[];
  readonly ownershipKnown: boolean;
}

export interface BorgPrunePrefixJob {
  readonly jobId: string;
  readonly repositoryId: string;
  readonly prefix: string;
  readonly prefixKind: 'literal' | 'pattern' | 'unknown';
}

export interface BorgPrunePrefixRevision {
  readonly inventoryComplete: boolean;
  readonly archives: readonly BorgPrunePrefixArchive[];
  readonly jobs: readonly BorgPrunePrefixJob[];
}

export interface BorgPrunePrefixOverlapInput {
  readonly base: BorgPrunePrefixRevision;
  readonly head: BorgPrunePrefixRevision;
}

export type BorgPrunePrefixUncertaintyReason =
  'incomplete-inventory' | 'unknown-ownership' | 'unsupported-prefix-pattern' | 'unknown-prefix';

export type BorgPrunePrefixOverlapStatus =
  'newly-includes-foreign-archives' | 'stable-foreign-overlap' | 'unchanged' | 'inconclusive';

export interface BorgPrunePrefixOverlapAssessment {
  readonly jobId: string;
  readonly repositoryId: string;
  readonly status: BorgPrunePrefixOverlapStatus;
  readonly newlyIncludedForeignArchiveCount: number;
  readonly priorForeignArchiveCount: number;
  readonly newlyIncludedForeignJobIds: readonly string[];
  readonly priorForeignJobIds: readonly string[];
  readonly uncertaintyReasons: readonly BorgPrunePrefixUncertaintyReason[];
  readonly countCapped: boolean;
  readonly evidenceLevel: 'model_inferred';
}

export interface BorgPrunePrefixOverlapReport {
  readonly checkerVersion: typeof BORG_PRUNE_PREFIX_OVERLAP_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly BorgPrunePrefixOverlapAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'This compares normalized literal-prefix selection against caller-supplied complete archive inventories and ownership metadata only.',
  'It does not execute Borg, infer deletion, contact repositories, inspect archive contents, or establish backup or restore success.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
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
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,255}$/.test(value);
}

function isLiteral(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,255}$/.test(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface NormalizedRevision {
  readonly inventoryComplete: boolean;
  readonly archives: readonly BorgPrunePrefixArchive[];
  readonly jobs: Map<string, BorgPrunePrefixJob>;
}

function normalizeRevision(raw: unknown): NormalizedRevision {
  if (
    !isRecord(raw) ||
    typeof raw.inventoryComplete !== 'boolean' ||
    !isDenseArray(raw.archives) ||
    !isDenseArray(raw.jobs) ||
    raw.archives.length > ITEM_LIMIT ||
    raw.jobs.length > ITEM_LIMIT
  )
    fail();

  const archiveKeys = new Set<string>();
  const archives: BorgPrunePrefixArchive[] = [];
  for (const item of raw.archives) {
    if (
      !isRecord(item) ||
      !isId(item.repositoryId) ||
      !isId(item.archiveName) ||
      typeof item.ownershipKnown !== 'boolean' ||
      !isDenseArray(item.ownerJobIds) ||
      item.ownerJobIds.length > ITEM_LIMIT ||
      item.ownerJobIds.some((id) => !isId(id)) ||
      new Set(item.ownerJobIds).size !== item.ownerJobIds.length ||
      (item.ownershipKnown && item.ownerJobIds.length === 0) ||
      (!item.ownershipKnown && item.ownerJobIds.length !== 0)
    )
      fail();
    const key = JSON.stringify([item.repositoryId, item.archiveName]);
    if (archiveKeys.has(key)) fail();
    archiveKeys.add(key);
    archives.push({
      repositoryId: item.repositoryId,
      archiveName: item.archiveName,
      ownerJobIds: [...item.ownerJobIds] as string[],
      ownershipKnown: item.ownershipKnown,
    });
  }

  const jobs = new Map<string, BorgPrunePrefixJob>();
  for (const item of raw.jobs) {
    if (
      !isRecord(item) ||
      !isId(item.jobId) ||
      !isId(item.repositoryId) ||
      (item.prefixKind !== 'literal' &&
        item.prefixKind !== 'pattern' &&
        item.prefixKind !== 'unknown') ||
      typeof item.prefix !== 'string' ||
      item.prefix.length < 1 ||
      item.prefix.length > 256 ||
      (item.prefixKind === 'literal' && !isLiteral(item.prefix))
    )
      fail();
    const key = JSON.stringify([item.jobId, item.repositoryId]);
    if (jobs.has(key)) fail();
    jobs.set(key, {
      jobId: item.jobId,
      repositoryId: item.repositoryId,
      prefix: item.prefix,
      prefixKind: item.prefixKind,
    });
  }
  return { inventoryComplete: raw.inventoryComplete, archives, jobs };
}

function selected(revision: NormalizedRevision, job: BorgPrunePrefixJob): BorgPrunePrefixArchive[] {
  if (job.prefixKind !== 'literal') return [];
  return revision.archives.filter(
    (archive) =>
      archive.repositoryId === job.repositoryId && archive.archiveName.startsWith(job.prefix),
  );
}

/** Compare actual archive identities selected by each job in base and head revisions. */
export function reviewBorgPrunePrefixOverlap(
  input: BorgPrunePrefixOverlapInput,
): BorgPrunePrefixOverlapReport {
  if (!isRecord(input)) fail();
  const base = normalizeRevision(input.base);
  const head = normalizeRevision(input.head);
  const keys = [...new Set([...base.jobs.keys(), ...head.jobs.keys()])].sort(compareText);
  const assessments = keys.map((key): BorgPrunePrefixOverlapAssessment => {
    const baseJob = base.jobs.get(key);
    const headJob = head.jobs.get(key);
    const job = headJob ?? baseJob!;
    const reasons = new Set<BorgPrunePrefixUncertaintyReason>();
    if (!base.inventoryComplete || !head.inventoryComplete) reasons.add('incomplete-inventory');
    for (const candidate of [baseJob, headJob]) {
      if (candidate?.prefixKind === 'pattern') reasons.add('unsupported-prefix-pattern');
      if (candidate?.prefixKind === 'unknown') reasons.add('unknown-prefix');
    }

    const baseSelected = baseJob ? selected(base, baseJob) : [];
    const headSelected = headJob ? selected(head, headJob) : [];
    const isForeign = (archive: BorgPrunePrefixArchive, currentJob: BorgPrunePrefixJob) =>
      archive.ownershipKnown && !archive.ownerJobIds.includes(currentJob.jobId);
    if ([...baseSelected, ...headSelected].some((archive) => !archive.ownershipKnown)) {
      reasons.add('unknown-ownership');
    }
    const baseForeign = baseSelected.filter((archive) => isForeign(archive, job));
    const headForeign = headSelected.filter((archive) => isForeign(archive, job));
    const baseNames = new Set(
      baseForeign.map((archive) => JSON.stringify([archive.repositoryId, archive.archiveName])),
    );
    const newlyIncluded = headForeign.filter(
      (archive) => !baseNames.has(JSON.stringify([archive.repositoryId, archive.archiveName])),
    );
    const newlyForeignJobIds = [
      ...new Set(
        newlyIncluded.flatMap((archive) => archive.ownerJobIds.filter((id) => id !== job.jobId)),
      ),
    ].sort(compareText);
    const priorForeignJobIds = [
      ...new Set(
        baseForeign.flatMap((archive) => archive.ownerJobIds.filter((id) => id !== job.jobId)),
      ),
    ].sort(compareText);
    const priorNames = new Set(
      headForeign.map((archive) => JSON.stringify([archive.repositoryId, archive.archiveName])),
    );
    const stablePriorCount = baseForeign.filter((archive) =>
      priorNames.has(JSON.stringify([archive.repositoryId, archive.archiveName])),
    ).length;
    const newCount = Math.min(newlyIncluded.length, COUNT_CAP);
    const priorCount = Math.min(stablePriorCount, COUNT_CAP);
    const uncertaintyReasons = [...reasons].sort(compareText);
    const status: BorgPrunePrefixOverlapStatus = uncertaintyReasons.length
      ? 'inconclusive'
      : newlyIncluded.length > 0
        ? 'newly-includes-foreign-archives'
        : stablePriorCount > 0
          ? 'stable-foreign-overlap'
          : 'unchanged';
    return {
      jobId: job.jobId,
      repositoryId: job.repositoryId,
      status,
      newlyIncludedForeignArchiveCount: newCount,
      priorForeignArchiveCount: priorCount,
      newlyIncludedForeignJobIds: newlyForeignJobIds,
      priorForeignJobIds,
      uncertaintyReasons,
      countCapped: newlyIncluded.length > COUNT_CAP || stablePriorCount > COUNT_CAP,
      evidenceLevel: 'model_inferred',
    };
  });
  return {
    checkerVersion: BORG_PRUNE_PREFIX_OVERLAP_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
