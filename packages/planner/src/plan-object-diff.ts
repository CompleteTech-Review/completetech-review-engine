/** Offline diff for a caller-approved, ordered plan and a complete inventory. */
export type ObjectKey = `${'label' | 'issue' | 'milestone' | 'sub_issue' | 'blocked_by'}:${string}`;
export type ApprovedObject = Readonly<{ key: ObjectKey; digest: string }>;
export type InventoryObject = ApprovedObject & Readonly<{ id: string }>;
export type InventorySnapshot = Readonly<{
  repository: string;
  complete: true;
  objects: readonly InventoryObject[];
}>;
export type DiffEntry = ApprovedObject &
  (Readonly<{ action: 'create' }> | Readonly<{ action: 'update' | 'no_op'; id: string }>);

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function validObject(object: ApprovedObject): boolean {
  if (
    !object ||
    typeof object.key !== 'string' ||
    typeof object.digest !== 'string' ||
    !object.digest.length
  )
    return false;
  return /^(?:label|issue|milestone|sub_issue|blocked_by):\s*\S/.test(object.key);
}

/** The caller must establish approval, ordering, repository identity and snapshot completeness. */
export function planObjectDiff(
  repository: string,
  approved: readonly ApprovedObject[],
  inventory: InventorySnapshot,
): DiffEntry[] {
  if (!nonempty(repository) || !inventory || inventory.repository !== repository) {
    throw new Error('repository mismatch');
  }
  if (inventory.complete !== true || !Array.isArray(inventory.objects)) {
    throw new Error('inventory must be complete');
  }
  if (!Array.isArray(approved) || approved.length === 0) throw new Error('empty plan');

  const observed = new Map<ObjectKey, InventoryObject>();
  const ids = new Set<string>();
  for (const object of inventory.objects) {
    if (!validObject(object) || !nonempty(object.id)) throw new Error('invalid inventory object');
    if (observed.has(object.key)) throw new Error('duplicate inventory key');
    if (ids.has(object.id)) throw new Error('duplicate inventory identity');
    observed.set(object.key, object);
    ids.add(object.id);
  }

  const keys = new Set<ObjectKey>();
  return Array.from(approved, (object) => {
    if (!validObject(object)) throw new Error('invalid approved object');
    if (keys.has(object.key)) throw new Error('duplicate approved key');
    keys.add(object.key);
    const existing = observed.get(object.key);
    if (!existing) return { key: object.key, digest: object.digest, action: 'create' };
    return {
      key: object.key,
      digest: object.digest,
      action: existing.digest === object.digest ? 'no_op' : 'update',
      id: existing.id,
    };
  });
}
