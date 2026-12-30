/** Offline comparison of caller-resolved failure-domain labels for retained backup copies. */
export const BACKUP_COPY_INDEPENDENCE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const COMPARISON_LIMIT = 10000;

export interface BackupCopyPlacement {
  readonly backupSetId: string;
  readonly copyId: string;
  readonly destinationId: string;
  readonly domainScope: string;
  /** Missing labels remain uncertain; values are opaque caller-resolved identities. */
  readonly domainId?: string;
}

export interface BackupCopyInventory {
  readonly inventoryComplete: boolean;
  readonly placements: readonly BackupCopyPlacement[];
}

export interface BackupCopyIndependenceInput {
  /** The one failure-domain level compared, such as region or account. */
  readonly domainScope: string;
  /** Caller supplied minimum distinct domains; no target is selected by this helper. */
  readonly minimumIndependentDomains: number;
  readonly before: BackupCopyInventory;
  readonly after: BackupCopyInventory;
}

export type BackupCopyIndependenceStatus =
  'independent' | 'decreased' | 'below-minimum' | 'decreased-below-minimum' | 'unknown';

export interface SharedBackupDomain {
  readonly domainId: string;
  readonly copyIds: readonly string[];
  readonly destinationIds: readonly string[];
}

export interface BackupSetIndependenceAssessment {
  readonly backupSetId: string;
  readonly status: BackupCopyIndependenceStatus;
  readonly beforeDomainCount: number;
  readonly afterDomainCount: number;
  readonly minimumIndependentDomains: number;
  readonly sharedDomains: readonly SharedBackupDomain[];
  readonly evidenceLevel: 'model_inferred';
}

export interface BackupCopyIndependenceReport {
  readonly checkerVersion: typeof BACKUP_COPY_INDEPENDENCE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly domainScope: string;
  readonly assessments: readonly BackupSetIndependenceAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Failure-domain labels and retained-copy inventories are caller supplied; labels are not independently verified.',
  'Only backup sets present in both bounded inventories are compared; an incomplete inventory makes its assessment unknown.',
  'Distinct declared domains do not prove storage isolation, backup execution, integrity, recoverability, or restore success.',
  'The caller supplies the minimum domain count; this helper selects no redundancy target and inspects no storage.',
  'All outputs are model_inferred observations from normalized metadata only.',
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

function normalizeInventory(
  value: unknown,
  domainScope: string,
): {
  readonly inventoryComplete: boolean;
  readonly sets: ReadonlyMap<string, readonly BackupCopyPlacement[]>;
} {
  if (
    !isRecord(value) ||
    typeof value.inventoryComplete !== 'boolean' ||
    !isDenseArray(value.placements)
  )
    fail();
  if (value.placements.length > ITEM_LIMIT) fail();
  const sets = new Map<string, BackupCopyPlacement[]>();
  const copyIds = new Set<string>();
  for (const raw of value.placements) {
    if (
      !isRecord(raw) ||
      !isId(raw.backupSetId) ||
      !isId(raw.copyId) ||
      !isId(raw.destinationId) ||
      raw.domainScope !== domainScope ||
      (raw.domainId !== undefined && !isId(raw.domainId))
    )
      fail();
    const uniqueCopyKey = JSON.stringify([raw.backupSetId, raw.copyId]);
    if (copyIds.has(uniqueCopyKey)) fail();
    copyIds.add(uniqueCopyKey);
    const placement: BackupCopyPlacement = {
      backupSetId: raw.backupSetId,
      copyId: raw.copyId,
      destinationId: raw.destinationId,
      domainScope,
      ...(raw.domainId === undefined ? {} : { domainId: raw.domainId }),
    };
    const list = sets.get(placement.backupSetId) ?? [];
    list.push(placement);
    sets.set(placement.backupSetId, list);
  }
  return { inventoryComplete: value.inventoryComplete, sets };
}

function assessSet(
  backupSetId: string,
  before: readonly BackupCopyPlacement[],
  after: readonly BackupCopyPlacement[],
  beforeComplete: boolean,
  afterComplete: boolean,
  minimum: number,
): BackupSetIndependenceAssessment {
  const beforeDomains = new Set(
    before.flatMap((entry) => (entry.domainId ? [entry.domainId] : [])),
  );
  const afterDomains = new Set(after.flatMap((entry) => (entry.domainId ? [entry.domainId] : [])));
  const groups = new Map<string, BackupCopyPlacement[]>();
  for (const placement of after) {
    if (placement.domainId === undefined) continue;
    const group = groups.get(placement.domainId) ?? [];
    group.push(placement);
    groups.set(placement.domainId, group);
  }
  const sharedDomains = [...groups]
    .filter(([, copies]) => copies.length > 1)
    .sort(([a], [b]) => compareText(a, b))
    .map(([domainId, copies]) => ({
      domainId,
      copyIds: copies.map((entry) => entry.copyId).sort(compareText),
      destinationIds: [...new Set(copies.map((entry) => entry.destinationId))].sort(compareText),
    }));
  const uncertain =
    !beforeComplete ||
    !afterComplete ||
    before.some((entry) => entry.domainId === undefined) ||
    after.some((entry) => entry.domainId === undefined);
  const decreased = afterDomains.size < beforeDomains.size;
  const below = afterDomains.size < minimum;
  const status: BackupCopyIndependenceStatus = uncertain
    ? 'unknown'
    : decreased && below
      ? 'decreased-below-minimum'
      : below
        ? 'below-minimum'
        : decreased
          ? 'decreased'
          : 'independent';
  return {
    backupSetId,
    status,
    beforeDomainCount: beforeDomains.size,
    afterDomainCount: afterDomains.size,
    minimumIndependentDomains: minimum,
    sharedDomains,
    evidenceLevel: 'model_inferred',
  };
}

/** Compare distinct caller-labeled failure domains for matching retained backup sets. */
export function reviewBackupCopyIndependence(
  input: BackupCopyIndependenceInput,
): BackupCopyIndependenceReport {
  if (
    !isRecord(input) ||
    !isId(input.domainScope) ||
    !Number.isSafeInteger(input.minimumIndependentDomains) ||
    (input.minimumIndependentDomains as number) < 1
  )
    fail();
  const before = normalizeInventory(input.before, input.domainScope);
  const after = normalizeInventory(input.after, input.domainScope);
  const setIds = [...before.sets.keys()].filter((id) => after.sets.has(id)).sort(compareText);
  if (setIds.length > ITEM_LIMIT || before.sets.size * after.sets.size > COMPARISON_LIMIT) fail();
  const assessments = setIds.map((id) =>
    assessSet(
      id,
      before.sets.get(id)!,
      after.sets.get(id)!,
      before.inventoryComplete,
      after.inventoryComplete,
      input.minimumIndependentDomains as number,
    ),
  );
  return {
    checkerVersion: BACKUP_COPY_INDEPENDENCE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    domainScope: input.domainScope,
    assessments,
    limitations: [...LIMITATIONS],
  };
}
