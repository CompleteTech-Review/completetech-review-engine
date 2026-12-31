/** Compares caller-resolved dbt data-test attachments for lost column scope. */
const INVENTORY_LIMIT = 5000;
const ID_LIMIT = 512;

export type DbtTestColumnScope =
  { readonly kind: 'column'; readonly columnName: string } | { readonly kind: 'model' };

export interface DbtTestColumnAttachment {
  /** Manifest identity, which may change after a file move. */
  readonly testId: string;
  /** Caller-resolved stable logical identity across the two manifests. */
  readonly logicalTestId: string;
  readonly modelId: string;
  /** Null is allowed only when attachment resolution failed. */
  readonly scope: DbtTestColumnScope | null;
  readonly enabled: boolean;
  readonly resolved: boolean;
  /** Caller-supplied semantic equivalence for replacement tests. */
  readonly equivalenceKey?: string;
}

export interface DbtTestColumnScopeInventory {
  readonly complete: boolean;
  readonly attachments: readonly DbtTestColumnAttachment[];
}

export interface DbtTestColumnScopeChange {
  readonly logicalTestId: string;
  readonly modelId: string;
  readonly originalColumn: string;
  readonly change: 'retargeted' | 'model-wide' | 'disabled' | 'removed';
}

export type DbtTestColumnScopeUncomparable =
  | { readonly reason: 'incomplete-base-inventory' }
  | { readonly reason: 'incomplete-head-inventory' }
  | {
      readonly logicalTestId: string;
      readonly modelId: string;
      readonly reason: 'unresolved-attachment';
    };

/** Compare explicit, caller-resolved test attachments without reading test SQL or arguments. */
export function compareDbtTestColumnScope(input: {
  readonly base: DbtTestColumnScopeInventory;
  readonly head: DbtTestColumnScopeInventory;
}): {
  readonly changes: readonly DbtTestColumnScopeChange[];
  readonly uncomparable: readonly DbtTestColumnScopeUncomparable[];
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt test column-scope inventory');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const columnOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= ID_LIMIT;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const index = (inventory: DbtTestColumnScopeInventory) => {
    if (
      !inventory ||
      typeof inventory !== 'object' ||
      Array.isArray(inventory) ||
      typeof inventory.complete !== 'boolean' ||
      !Array.isArray(inventory.attachments) ||
      inventory.attachments.length > INVENTORY_LIMIT
    )
      throw invalid();
    const byLogicalId = new Map<string, DbtTestColumnAttachment>();
    const testIds = new Set<string>();
    for (const attachment of inventory.attachments) {
      if (
        !attachment ||
        typeof attachment !== 'object' ||
        Array.isArray(attachment) ||
        !idOk(attachment.testId) ||
        !idOk(attachment.logicalTestId) ||
        !idOk(attachment.modelId) ||
        typeof attachment.enabled !== 'boolean' ||
        typeof attachment.resolved !== 'boolean' ||
        byLogicalId.has(attachment.logicalTestId) ||
        testIds.has(attachment.testId) ||
        (attachment.equivalenceKey !== undefined && !idOk(attachment.equivalenceKey))
      )
        throw invalid();
      if (attachment.scope === null) {
        if (attachment.resolved) throw invalid();
      } else if (
        !attachment.scope ||
        typeof attachment.scope !== 'object' ||
        Array.isArray(attachment.scope) ||
        (attachment.scope.kind === 'column' && !columnOk(attachment.scope.columnName)) ||
        (attachment.scope.kind !== 'column' && attachment.scope.kind !== 'model')
      ) {
        throw invalid();
      }
      byLogicalId.set(attachment.logicalTestId, attachment);
      testIds.add(attachment.testId);
    }
    return { byLogicalId, attachments: inventory.attachments };
  };

  const base = index(input.base);
  const head = index(input.head);
  if (!input.base.complete)
    return {
      changes: [],
      uncomparable: [{ reason: 'incomplete-base-inventory' }],
      evidenceLevel: 'model_inferred',
    };
  if (!input.head.complete)
    return {
      changes: [],
      uncomparable: [{ reason: 'incomplete-head-inventory' }],
      evidenceLevel: 'model_inferred',
    };

  const changes: DbtTestColumnScopeChange[] = [];
  const uncomparable: DbtTestColumnScopeUncomparable[] = [];
  for (const before of [...base.attachments].sort((a, b) =>
    a.logicalTestId.localeCompare(b.logicalTestId),
  )) {
    if (!before.enabled) continue;
    if (!before.resolved || before.scope === null) {
      uncomparable.push({
        logicalTestId: before.logicalTestId,
        modelId: before.modelId,
        reason: 'unresolved-attachment',
      });
      continue;
    }
    if (before.scope.kind !== 'column') continue;
    const modelId = before.modelId;
    const originalColumn = before.scope.columnName;
    const after = head.byLogicalId.get(before.logicalTestId);
    if (after && (!after.resolved || after.scope === null)) {
      uncomparable.push({
        logicalTestId: before.logicalTestId,
        modelId,
        reason: 'unresolved-attachment',
      });
      continue;
    }
    const protectedByEquivalent =
      before.equivalenceKey !== undefined &&
      head.attachments.some(
        (candidate) =>
          candidate.enabled &&
          candidate.resolved &&
          candidate.scope?.kind === 'column' &&
          candidate.modelId === modelId &&
          candidate.scope.columnName === originalColumn &&
          candidate.equivalenceKey === before.equivalenceKey,
      );
    if (protectedByEquivalent) continue;
    if (after?.enabled && after.modelId === modelId && after.scope?.kind === 'column') {
      if (after.scope.columnName !== originalColumn)
        changes.push({
          logicalTestId: before.logicalTestId,
          modelId,
          originalColumn,
          change: 'retargeted',
        });
      continue;
    }
    const change =
      after && after.modelId === modelId && after.scope?.kind === 'model'
        ? 'model-wide'
        : after && after.modelId === modelId && !after.enabled
          ? 'disabled'
          : 'removed';
    changes.push({ logicalTestId: before.logicalTestId, modelId, originalColumn, change });
  }
  return { changes, uncomparable, evidenceLevel: 'model_inferred' };
}
