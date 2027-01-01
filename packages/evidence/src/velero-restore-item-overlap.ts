/** Offline comparison of explicitly selected items in caller-normalized Velero restore plans. */
export const VELERO_RESTORE_ITEM_OVERLAP_VERSION = '1.0.0';

const PLAN_LIMIT = 1000;
const ITEM_LIMIT = 10000;
const REF_LIMIT = 20000;

export interface VeleroRestoreItem {
  readonly backupId: string;
  readonly apiGroup: string;
  readonly kind: string;
  readonly scope: 'cluster' | 'namespaced' | 'unknown';
  readonly namespace?: string;
  readonly name: string;
  readonly selection: 'selected' | 'filtered';
}

export interface VeleroRestorePlan {
  readonly planId: string;
  readonly destinationClusterId: string;
  readonly inventoryComplete: boolean;
  readonly namespaceMappings: Readonly<Record<string, string>>;
  readonly items: readonly VeleroRestoreItem[];
}

export interface VeleroRestoreItemOverlapInput {
  readonly plans: readonly VeleroRestorePlan[];
}

export interface VeleroRestorePlanRef {
  readonly planId: string;
  readonly backupId: string;
}

export interface VeleroRestoreItemIdentity {
  readonly destinationClusterId: string;
  readonly apiGroup: string;
  readonly kind: string;
  readonly namespace: string | null;
  readonly name: string;
}

export interface VeleroRestoreItemCollision {
  readonly item: VeleroRestoreItemIdentity;
  readonly plans: readonly [VeleroRestorePlanRef, VeleroRestorePlanRef];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroRestoreItemScopeConflict {
  readonly planId: string;
  readonly backupId: string;
  readonly apiGroup: string;
  readonly kind: string;
  readonly name: string;
  readonly reason: 'scope-mismatch';
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroRestoreItemOverlapReport {
  readonly checkerVersion: typeof VELERO_RESTORE_ITEM_OVERLAP_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly collisions: readonly VeleroRestoreItemCollision[];
  readonly scopeConflicts: readonly VeleroRestoreItemScopeConflict[];
  readonly incompleteInventoryPlanIds: readonly string[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized selections; this helper does not parse Velero objects, authenticate inventory provenance, or contact clusters.',
  'Only explicitly selected items with known scope are compared. Filtered, unknown-scope, and absent items do not establish overlap.',
  'Cluster-scoped items ignore namespace fields and namespace mappings. Namespaced items use the supplied source-to-destination namespace mapping, or their source namespace when unmapped.',
  'A collision means distinct backup origins select the same destination identity. It does not predict restore ordering, overwrite behavior, or success.',
  'Live restores, recovery guarantees, backup execution, and data contents are outside this offline assessment.',
]);

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const dense = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
};
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const apiGroup = (value: unknown): value is string =>
  value === '' || (typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value));
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const itemKey = (item: VeleroRestoreItemIdentity): string =>
  JSON.stringify([item.destinationClusterId, item.apiGroup, item.kind, item.namespace, item.name]);
const itemFromKey = (key: string): VeleroRestoreItemIdentity => {
  const [destinationClusterId, apiGroup, kind, namespace, name] = JSON.parse(key) as [
    string,
    string,
    string,
    string | null,
    string,
  ];
  return { destinationClusterId, apiGroup, kind, namespace, name };
};
const planRefKey = (ref: VeleroRestorePlanRef): string =>
  JSON.stringify([ref.planId, ref.backupId]);

/** Finds shared destination identities selected from distinct backup origins. */
export function reviewVeleroRestoreItemOverlap(
  input: VeleroRestoreItemOverlapInput,
): VeleroRestoreItemOverlapReport {
  if (!record(input) || !dense(input.plans) || input.plans.length > PLAN_LIMIT) return fail();
  const planIds = new Set<string>();
  const groups = new Map<string, Map<string, VeleroRestorePlanRef>>();
  const incompleteInventoryPlanIds: string[] = [];
  const scopeConflicts: VeleroRestoreItemScopeConflict[] = [];
  let totalItems = 0;
  let refs = 0;

  for (const rawPlan of input.plans) {
    if (
      !record(rawPlan) ||
      !id(rawPlan.planId) ||
      !id(rawPlan.destinationClusterId) ||
      typeof rawPlan.inventoryComplete !== 'boolean' ||
      !record(rawPlan.namespaceMappings) ||
      !dense(rawPlan.items)
    )
      return fail();
    if (planIds.has(rawPlan.planId)) return fail();
    planIds.add(rawPlan.planId);
    if (!rawPlan.inventoryComplete) incompleteInventoryPlanIds.push(rawPlan.planId);
    totalItems += rawPlan.items.length;
    if (totalItems > ITEM_LIMIT) return fail();

    const scopes = new Map<string, Set<string>>();
    for (const rawItem of rawPlan.items) {
      if (
        !record(rawItem) ||
        !id(rawItem.backupId) ||
        !apiGroup(rawItem.apiGroup) ||
        !id(rawItem.kind) ||
        !id(rawItem.name) ||
        (rawItem.scope !== 'cluster' &&
          rawItem.scope !== 'namespaced' &&
          rawItem.scope !== 'unknown') ||
        (rawItem.namespace !== undefined && !id(rawItem.namespace)) ||
        (rawItem.selection !== 'selected' && rawItem.selection !== 'filtered')
      )
        return fail();
      if (rawItem.selection === 'filtered') continue;
      const key = JSON.stringify([rawItem.backupId, rawItem.apiGroup, rawItem.kind, rawItem.name]);
      const known = scopes.get(key) ?? new Set<string>();
      if (rawItem.scope !== 'unknown') known.add(rawItem.scope);
      scopes.set(key, known);
    }
    const conflictingKeys = new Set<string>();
    for (const [key, known] of scopes) {
      if (known.size > 1) {
        conflictingKeys.add(key);
        const [backupId, group, kind, name] = JSON.parse(key) as [string, string, string, string];
        scopeConflicts.push({
          planId: rawPlan.planId,
          backupId,
          apiGroup: group,
          kind,
          name,
          reason: 'scope-mismatch',
          evidenceLevel: 'model_inferred',
        });
      }
    }

    const mappings = new Map<string, string>();
    for (const [source, destination] of Object.entries(rawPlan.namespaceMappings)) {
      refs++;
      if (!id(source) || !id(destination) || refs > REF_LIMIT) return fail();
      mappings.set(source, destination);
    }
    const seen = new Set<string>();
    for (const rawItem of rawPlan.items) {
      if (
        !record(rawItem) ||
        !id(rawItem.backupId) ||
        !apiGroup(rawItem.apiGroup) ||
        !id(rawItem.kind) ||
        !id(rawItem.name) ||
        (rawItem.scope !== 'cluster' &&
          rawItem.scope !== 'namespaced' &&
          rawItem.scope !== 'unknown') ||
        (rawItem.namespace !== undefined && !id(rawItem.namespace)) ||
        (rawItem.selection !== 'selected' && rawItem.selection !== 'filtered')
      )
        return fail();
      if (rawItem.scope === 'namespaced' && rawItem.namespace === undefined) return fail();
      if (rawItem.selection === 'filtered' || rawItem.scope === 'unknown') continue;
      if (
        conflictingKeys.has(
          JSON.stringify([rawItem.backupId, rawItem.apiGroup, rawItem.kind, rawItem.name]),
        )
      )
        continue;
      const namespace =
        rawItem.scope === 'cluster'
          ? null
          : (mappings.get(rawItem.namespace!) ?? rawItem.namespace!);
      const identity: VeleroRestoreItemIdentity = {
        destinationClusterId: rawPlan.destinationClusterId,
        apiGroup: rawItem.apiGroup,
        kind: rawItem.kind,
        namespace,
        name: rawItem.name,
      };
      const identityKey = itemKey(identity);
      const originKey = JSON.stringify([identityKey, rawItem.backupId]);
      if (seen.has(originKey)) continue;
      seen.add(originKey);
      let origins = groups.get(identityKey);
      if (!origins) {
        origins = new Map();
        groups.set(identityKey, origins);
      }
      const ref = { planId: rawPlan.planId, backupId: rawItem.backupId };
      origins.set(planRefKey(ref), ref);
    }
  }

  const collisions: VeleroRestoreItemCollision[] = [];
  for (const [key, origins] of groups) {
    const refsForItem = [...origins.values()].sort((a, b) => cmp(planRefKey(a), planRefKey(b)));
    for (let i = 0; i < refsForItem.length; i++) {
      for (let j = i + 1; j < refsForItem.length; j++) {
        const left = refsForItem[i]!;
        const right = refsForItem[j]!;
        if (left.planId === right.planId || left.backupId === right.backupId) continue;
        collisions.push({
          item: itemFromKey(key),
          plans: [left, right],
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  collisions.sort(
    (a, b) =>
      cmp(itemKey(a.item), itemKey(b.item)) ||
      cmp(planRefKey(a.plans[0]), planRefKey(b.plans[0])) ||
      cmp(planRefKey(a.plans[1]), planRefKey(b.plans[1])),
  );
  incompleteInventoryPlanIds.sort(cmp);
  scopeConflicts.sort((a, b) =>
    cmp(
      JSON.stringify([a.planId, a.backupId, a.apiGroup, a.kind, a.name]),
      JSON.stringify([b.planId, b.backupId, b.apiGroup, b.kind, b.name]),
    ),
  );
  return {
    checkerVersion: VELERO_RESTORE_ITEM_OVERLAP_VERSION,
    evidenceLevel: 'model_inferred',
    collisions,
    scopeConflicts,
    incompleteInventoryPlanIds,
    limitations: [...LIMITATIONS],
  };
}
