/** Offline check of whether required resource kinds survive Velero backup and restore selections. */
export const VELERO_BACKUP_RESTORE_KIND_INTERSECTION_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const API_GROUP_PATTERN = /^(?:|[a-z0-9](?:[a-z0-9.-]{0,126}[a-z0-9])?)$/;
const PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]{1,256}$/;

export type VeleroResourceScope = 'namespaced' | 'cluster';

export interface VeleroCanonicalResourceKind {
  /** Empty string represents the core Kubernetes API group. */
  readonly apiGroup: string;
  readonly kind: string;
  readonly scope: VeleroResourceScope;
  /** Required for namespaced scope; must be omitted for cluster scope. */
  readonly namespace?: string;
}

export interface VeleroSourceRef {
  readonly file: string;
  readonly line: number;
}

export type VeleroSelectorUncertaintyReason =
  'incomplete-extraction' | 'label-selector' | 'plugin-dependent' | 'unsupported' | 'wildcard';

export type VeleroKindSelection =
  | {
      readonly kind: 'explicit';
      /** Explicit inclusion list; explicit exclusions subtract from this set. */
      readonly included: readonly VeleroCanonicalResourceKind[];
      readonly excluded: readonly VeleroCanonicalResourceKind[];
      readonly source: VeleroSourceRef;
    }
  | {
      readonly kind: 'uncertain';
      readonly reason: VeleroSelectorUncertaintyReason;
      readonly source: VeleroSourceRef;
    };

export type VeleroSourceInventory =
  | {
      readonly kind: 'complete';
      readonly resources: readonly VeleroCanonicalResourceKind[];
      readonly source: VeleroSourceRef;
    }
  | {
      readonly kind: 'missing' | 'incomplete';
      readonly source: VeleroSourceRef;
    };

export interface VeleroBackupRestorePair {
  readonly pairId: string;
  readonly backupId: string;
  readonly restoreId: string;
  readonly backupSelection: VeleroKindSelection;
  readonly restoreSelection: VeleroKindSelection;
}

export interface VeleroRecoveryObjective {
  readonly objectiveId: string;
  readonly clusterId: string;
  readonly requiredKinds: readonly VeleroCanonicalResourceKind[];
  readonly inventory: VeleroSourceInventory;
  readonly pairs: readonly VeleroBackupRestorePair[];
}

export interface VeleroBackupRestoreKindIntersectionInput {
  readonly objectives: readonly VeleroRecoveryObjective[];
}

export type VeleroSideSelectionStatus = 'included' | 'excluded' | 'not-included' | 'unknown';
export type VeleroOmissionAttribution = 'backup' | 'restore' | 'both';
export type VeleroKindIntersectionStatus = 'survived' | 'omitted' | 'inconclusive';
export type VeleroPairStatus = 'survived' | 'omitted' | 'inconclusive';
export type VeleroObjectiveStatus = 'covered' | 'omitted' | 'inconclusive';

export type VeleroKindInconclusiveReason =
  | 'absent-from-source-inventory'
  | 'incomplete-source-inventory'
  | 'missing-source-inventory'
  | 'no-backup-restore-pair'
  | 'uncertain-backup-selector'
  | 'uncertain-restore-selector';

export interface VeleroKindIntersectionAssessment {
  readonly resource: VeleroCanonicalResourceKind;
  readonly status: VeleroKindIntersectionStatus;
  readonly inInventory: boolean | 'unknown';
  readonly backupStatus: VeleroSideSelectionStatus;
  readonly restoreStatus: VeleroSideSelectionStatus;
  readonly attribution?: VeleroOmissionAttribution;
  readonly inconclusiveReasons: readonly VeleroKindInconclusiveReason[];
  readonly sources: readonly VeleroSourceRef[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroPairIntersectionAssessment {
  readonly pairId: string;
  readonly backupId: string;
  readonly restoreId: string;
  readonly status: VeleroPairStatus;
  readonly survivingKinds: readonly VeleroCanonicalResourceKind[];
  readonly omittedKinds: readonly VeleroKindIntersectionAssessment[];
  readonly inconclusiveKinds: readonly VeleroKindIntersectionAssessment[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroObjectiveIntersectionAssessment {
  readonly objectiveId: string;
  readonly clusterId: string;
  readonly status: VeleroObjectiveStatus;
  readonly compatiblePairIds: readonly string[];
  readonly pairAssessments: readonly VeleroPairIntersectionAssessment[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroBackupRestoreKindIntersectionReport {
  readonly checkerVersion: typeof VELERO_BACKUP_RESTORE_KIND_INTERSECTION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly objectives: readonly VeleroObjectiveIntersectionAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized declarations; this helper does not parse manifests or authenticate cluster, inventory, backup, or restore provenance.',
  'Explicit exclusions subtract from explicit inclusions within the same selector; unlisted kinds are treated as not-included, and product or plugin defaults are not inferred.',
  'Missing or incomplete source inventories and uncertain selectors remain inconclusive and never establish survival or omission.',
  'Results are model_inferred configuration observations; no plugin behavior is inferred and no backup or restore is executed.',
]);

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isDenseArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) if (!(i in value)) return false;
  return true;
};
const isId = (value: unknown): value is string =>
  typeof value === 'string' && ID_PATTERN.test(value);

const UNCERTAINTY_REASONS = new Set<string>([
  'incomplete-extraction',
  'label-selector',
  'plugin-dependent',
  'unsupported',
  'wildcard',
]);

function normalizeSource(value: unknown): VeleroSourceRef {
  if (
    !isRecord(value) ||
    typeof value.file !== 'string' ||
    !PATH_PATTERN.test(value.file) ||
    !Number.isSafeInteger(value.line) ||
    (value.line as number) < 1
  ) {
    return fail();
  }
  return { file: value.file, line: value.line as number };
}

function normalizeResource(value: unknown): VeleroCanonicalResourceKind {
  if (
    !isRecord(value) ||
    typeof value.apiGroup !== 'string' ||
    !API_GROUP_PATTERN.test(value.apiGroup) ||
    !isId(value.kind) ||
    (value.scope !== 'namespaced' && value.scope !== 'cluster')
  ) {
    return fail();
  }
  if (value.scope === 'namespaced') {
    if (!isId(value.namespace)) return fail();
    return {
      apiGroup: value.apiGroup,
      kind: value.kind,
      scope: 'namespaced',
      namespace: value.namespace,
    };
  }
  if (value.namespace !== undefined) return fail();
  return { apiGroup: value.apiGroup, kind: value.kind, scope: 'cluster' };
}

function resourceKey(resource: VeleroCanonicalResourceKind): string {
  return JSON.stringify([
    resource.apiGroup,
    resource.kind,
    resource.scope,
    resource.namespace ?? null,
  ]);
}

function dedupeSources(sources: readonly VeleroSourceRef[]): readonly VeleroSourceRef[] {
  const map = new Map<string, VeleroSourceRef>();
  for (const source of sources) {
    map.set(`${source.file}:${source.line}`, source);
  }
  return [...map.entries()].sort((a, b) => compareText(a[0], b[0])).map(([, source]) => source);
}

interface NormalizedSelectionExplicit {
  readonly kind: 'explicit';
  readonly included: ReadonlySet<string>;
  readonly excluded: ReadonlySet<string>;
  readonly source: VeleroSourceRef;
}

interface NormalizedSelectionUncertain {
  readonly kind: 'uncertain';
  readonly reason: VeleroSelectorUncertaintyReason;
  readonly source: VeleroSourceRef;
}

type NormalizedSelection = NormalizedSelectionExplicit | NormalizedSelectionUncertain;

function normalizeResourceSet(value: unknown): { set: Set<string>; count: number } {
  if (!isDenseArray(value) || value.length > ITEM_LIMIT) return fail();
  const set = new Set<string>();
  for (const entry of value) {
    set.add(resourceKey(normalizeResource(entry)));
  }
  return { set, count: value.length };
}

function normalizeSelection(value: unknown): { selection: NormalizedSelection; count: number } {
  if (!isRecord(value)) return fail();
  const source = normalizeSource(value.source);
  if (value.kind === 'uncertain') {
    if (typeof value.reason !== 'string' || !UNCERTAINTY_REASONS.has(value.reason)) return fail();
    return {
      selection: {
        kind: 'uncertain',
        reason: value.reason as VeleroSelectorUncertaintyReason,
        source,
      },
      count: 0,
    };
  }
  if (value.kind === 'explicit') {
    const included = normalizeResourceSet(value.included);
    const excluded = normalizeResourceSet(value.excluded);
    return {
      selection: {
        kind: 'explicit',
        included: included.set,
        excluded: excluded.set,
        source,
      },
      count: included.count + excluded.count,
    };
  }
  return fail();
}

function evaluateSide(selection: NormalizedSelection, key: string): VeleroSideSelectionStatus {
  if (selection.kind === 'uncertain') return 'unknown';
  if (selection.excluded.has(key)) return 'excluded';
  if (selection.included.has(key)) return 'included';
  return 'not-included';
}

function isSideOmitted(status: VeleroSideSelectionStatus): boolean {
  return status === 'excluded' || status === 'not-included';
}

/**
 * Compares normalized Velero backup and restore selections per declared recovery objective
 * against a finite canonical inventory of resource identities.
 */
export function assessVeleroBackupRestoreKindIntersection(
  input: VeleroBackupRestoreKindIntersectionInput,
): VeleroBackupRestoreKindIntersectionReport {
  if (!isRecord(input) || !isDenseArray(input.objectives) || input.objectives.length > ITEM_LIMIT) {
    return fail();
  }

  let totalRefs = 0;
  const seenObjectives = new Set<string>();
  const normalizedObjectives: Array<{
    objectiveId: string;
    clusterId: string;
    required: Array<{ key: string; resource: VeleroCanonicalResourceKind }>;
    inventory:
      | { kind: 'complete'; resources: ReadonlySet<string>; source: VeleroSourceRef }
      | { kind: 'missing' | 'incomplete'; source: VeleroSourceRef };
    pairs: Array<{
      pairId: string;
      backupId: string;
      restoreId: string;
      backupSelection: NormalizedSelection;
      restoreSelection: NormalizedSelection;
    }>;
  }> = [];

  for (const objective of input.objectives) {
    if (
      !isRecord(objective) ||
      !isId(objective.objectiveId) ||
      !isId(objective.clusterId) ||
      !isDenseArray(objective.requiredKinds) ||
      objective.requiredKinds.length > ITEM_LIMIT ||
      !isRecord(objective.inventory) ||
      !isDenseArray(objective.pairs) ||
      objective.pairs.length > ITEM_LIMIT
    ) {
      return fail();
    }
    if (seenObjectives.has(objective.objectiveId)) return fail();
    seenObjectives.add(objective.objectiveId);

    const requiredMap = new Map<string, VeleroCanonicalResourceKind>();
    for (const raw of objective.requiredKinds) {
      const resource = normalizeResource(raw);
      const key = resourceKey(resource);
      if (requiredMap.has(key)) return fail();
      requiredMap.set(key, resource);
    }
    totalRefs += objective.requiredKinds.length;
    const required = [...requiredMap.entries()]
      .sort((a, b) => compareText(a[0], b[0]))
      .map(([key, resource]) => ({ key, resource }));

    const invSource = normalizeSource(objective.inventory.source);
    let inventory:
      | { kind: 'complete'; resources: ReadonlySet<string>; source: VeleroSourceRef }
      | { kind: 'missing' | 'incomplete'; source: VeleroSourceRef };
    if (objective.inventory.kind === 'complete') {
      const invResources = normalizeResourceSet(objective.inventory.resources);
      totalRefs += invResources.count;
      inventory = { kind: 'complete', resources: invResources.set, source: invSource };
    } else if (
      objective.inventory.kind === 'missing' ||
      objective.inventory.kind === 'incomplete'
    ) {
      inventory = { kind: objective.inventory.kind, source: invSource };
    } else {
      return fail();
    }

    const seenPairs = new Set<string>();
    const pairs: Array<{
      pairId: string;
      backupId: string;
      restoreId: string;
      backupSelection: NormalizedSelection;
      restoreSelection: NormalizedSelection;
    }> = [];
    for (const pair of objective.pairs) {
      if (!isRecord(pair) || !isId(pair.pairId) || !isId(pair.backupId) || !isId(pair.restoreId)) {
        return fail();
      }
      if (seenPairs.has(pair.pairId)) return fail();
      seenPairs.add(pair.pairId);
      const backup = normalizeSelection(pair.backupSelection);
      const restore = normalizeSelection(pair.restoreSelection);
      totalRefs += backup.count + restore.count;
      pairs.push({
        pairId: pair.pairId,
        backupId: pair.backupId,
        restoreId: pair.restoreId,
        backupSelection: backup.selection,
        restoreSelection: restore.selection,
      });
    }
    if (totalRefs > REF_LIMIT) return fail();
    pairs.sort((a, b) => compareText(a.pairId, b.pairId));
    normalizedObjectives.push({
      objectiveId: objective.objectiveId,
      clusterId: objective.clusterId,
      required,
      inventory,
      pairs,
    });
  }

  normalizedObjectives.sort((a, b) => compareText(a.objectiveId, b.objectiveId));

  const objectives = normalizedObjectives.map(
    (objective): VeleroObjectiveIntersectionAssessment => {
      const pairAssessments = objective.pairs.map((pair): VeleroPairIntersectionAssessment => {
        const survivingKinds: VeleroCanonicalResourceKind[] = [];
        const omittedKinds: VeleroKindIntersectionAssessment[] = [];
        const inconclusiveKinds: VeleroKindIntersectionAssessment[] = [];

        for (const { key, resource } of objective.required) {
          const reasons = new Set<VeleroKindInconclusiveReason>();
          const { inventory } = objective;
          let inInventory: boolean | 'unknown';
          if (inventory.kind === 'complete') {
            if (inventory.resources.has(key)) {
              inInventory = true;
            } else {
              inInventory = false;
              reasons.add('absent-from-source-inventory');
            }
          } else if (inventory.kind === 'missing') {
            inInventory = 'unknown';
            reasons.add('missing-source-inventory');
          } else {
            inInventory = 'unknown';
            reasons.add('incomplete-source-inventory');
          }

          const backupStatus = evaluateSide(pair.backupSelection, key);
          const restoreStatus = evaluateSide(pair.restoreSelection, key);
          if (backupStatus === 'unknown') reasons.add('uncertain-backup-selector');
          if (restoreStatus === 'unknown') reasons.add('uncertain-restore-selector');

          const inconclusiveReasons = [...reasons].sort(compareText);
          const sources = dedupeSources([
            objective.inventory.source,
            pair.backupSelection.source,
            pair.restoreSelection.source,
          ]);

          if (inconclusiveReasons.length > 0) {
            inconclusiveKinds.push({
              resource,
              status: 'inconclusive',
              inInventory,
              backupStatus,
              restoreStatus,
              inconclusiveReasons,
              sources,
              evidenceLevel: 'model_inferred',
            });
            continue;
          }

          const backupOmitted = isSideOmitted(backupStatus);
          const restoreOmitted = isSideOmitted(restoreStatus);
          if (backupOmitted || restoreOmitted) {
            const attribution: VeleroOmissionAttribution =
              backupOmitted && restoreOmitted ? 'both' : backupOmitted ? 'backup' : 'restore';
            omittedKinds.push({
              resource,
              status: 'omitted',
              inInventory,
              backupStatus,
              restoreStatus,
              attribution,
              inconclusiveReasons: [],
              sources,
              evidenceLevel: 'model_inferred',
            });
            continue;
          }

          survivingKinds.push(resource);
        }

        const status: VeleroPairStatus =
          inconclusiveKinds.length > 0
            ? 'inconclusive'
            : omittedKinds.length > 0
              ? 'omitted'
              : 'survived';

        return {
          pairId: pair.pairId,
          backupId: pair.backupId,
          restoreId: pair.restoreId,
          status,
          survivingKinds,
          omittedKinds,
          inconclusiveKinds,
          evidenceLevel: 'model_inferred',
        };
      });

      const compatiblePairIds = pairAssessments
        .filter((pair) => pair.status === 'survived')
        .map((pair) => pair.pairId);

      const status: VeleroObjectiveStatus =
        compatiblePairIds.length > 0
          ? 'covered'
          : pairAssessments.length === 0 ||
              pairAssessments.some((pair) => pair.status === 'inconclusive')
            ? 'inconclusive'
            : 'omitted';

      return {
        objectiveId: objective.objectiveId,
        clusterId: objective.clusterId,
        status,
        compatiblePairIds,
        pairAssessments,
        evidenceLevel: 'model_inferred',
      };
    },
  );

  return {
    checkerVersion: VELERO_BACKUP_RESTORE_KIND_INTERSECTION_VERSION,
    evidenceLevel: 'model_inferred',
    objectives,
    limitations: [...LIMITATIONS],
  };
}
