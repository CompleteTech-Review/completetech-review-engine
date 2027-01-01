type RecordValue = Record<string, unknown>;

interface NodeBudget {
  readonly id: string;
  readonly budgetBytes: bigint;
}

interface Placement {
  readonly nodeId: string;
  readonly copies: bigint;
}

interface EntryGroup {
  readonly scope: string;
  readonly name: string;
  readonly entrySizeBytes: bigint;
  readonly entryCount: bigint;
  readonly assignments?: readonly Placement[];
}

export interface CacheTierCapacityAmplificationResult {
  readonly nodes: readonly {
    readonly nodeId: string;
    readonly budgetBytes: string;
    readonly projectedBytes: string | null;
    readonly status: 'within-budget' | 'overcommitted' | 'inconclusive';
    readonly contributingGroups: readonly { readonly scope: string; readonly name: string }[];
    readonly unspecifiedGroups: readonly { readonly scope: string; readonly name: string }[];
  }[];
  readonly removedNodeAssignments: readonly {
    readonly nodeId: string;
    readonly scope: string;
    readonly name: string;
    readonly copies: string;
  }[];
  readonly evidenceLevel: 'model_inferred';
}

function fail(): never {
  throw new Error('invalid normalized cache tier capacity input');
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactNonnegativeInteger(value: unknown): bigint {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) fail();
    return BigInt(value);
  }
  if (typeof value === 'string' && /^(0|[1-9][0-9]{0,99})$/.test(value)) return BigInt(value);
  return fail();
}

function identity(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

function keysAre(value: RecordValue, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function parseNodes(value: unknown): NodeBudget[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 1000) fail();
  const nodes = value.map((item): NodeBudget => {
    if (!isRecord(item) || !keysAre(item, ['id', 'budgetBytes']) || !identity(item.id)) fail();
    return { id: item.id, budgetBytes: exactNonnegativeInteger(item.budgetBytes) };
  });
  if (new Set(nodes.map(({ id }) => id)).size !== nodes.length) fail();
  return nodes;
}

function parseGroups(value: unknown): EntryGroup[] {
  if (!Array.isArray(value) || value.length > 1000) fail();
  const groups = value.map((item): EntryGroup => {
    if (
      !isRecord(item) ||
      !keysAre(item, ['scope', 'name', 'entrySizeBytes', 'entryCount', 'assignments']) ||
      !identity(item.scope) ||
      !identity(item.name)
    )
      fail();
    let assignments: Placement[] | undefined;
    if (item.assignments !== undefined) {
      if (!Array.isArray(item.assignments) || item.assignments.length > 1000) fail();
      assignments = item.assignments.map((placement): Placement => {
        if (
          !isRecord(placement) ||
          !keysAre(placement, ['nodeId', 'copies']) ||
          !identity(placement.nodeId)
        )
          fail();
        return { nodeId: placement.nodeId, copies: exactNonnegativeInteger(placement.copies) };
      });
      if (new Set(assignments.map(({ nodeId }) => nodeId)).size !== assignments.length) fail();
    }
    return {
      scope: item.scope,
      name: item.name,
      entrySizeBytes: exactNonnegativeInteger(item.entrySizeBytes),
      entryCount: exactNonnegativeInteger(item.entryCount),
      ...(assignments === undefined ? {} : { assignments }),
    };
  });
  if (
    new Set(groups.map(({ scope, name }) => JSON.stringify([scope, name]))).size !== groups.length
  )
    fail();
  return groups;
}

/** Projects explicitly assigned cache copies against independent per-node byte budgets. */
export function reviewCacheTierCapacityAmplification(
  input: unknown,
): CacheTierCapacityAmplificationResult {
  if (!isRecord(input) || !keysAre(input, ['nodes', 'groups'])) fail();
  const nodes = parseNodes(input.nodes);
  const groups = parseGroups(input.groups);
  const nodeIds = new Set(nodes.map(({ id }) => id));
  const removedNodeAssignments: CacheTierCapacityAmplificationResult['removedNodeAssignments'][number][] =
    [];

  for (const group of groups) {
    for (const placement of group.assignments ?? []) {
      if (!nodeIds.has(placement.nodeId)) {
        removedNodeAssignments.push({
          nodeId: placement.nodeId,
          scope: group.scope,
          name: group.name,
          copies: placement.copies.toString(),
        });
      }
    }
  }
  removedNodeAssignments.sort(
    (a, b) =>
      a.nodeId.localeCompare(b.nodeId) ||
      a.scope.localeCompare(b.scope) ||
      a.name.localeCompare(b.name),
  );

  const projectedNodes = nodes.map((node) => {
    let projectedBytes = 0n;
    let complete = true;
    const contributingGroups: { scope: string; name: string }[] = [];
    const unspecifiedGroups: { scope: string; name: string }[] = [];
    for (const group of groups) {
      const placement = group.assignments?.find(({ nodeId }) => nodeId === node.id);
      if (!placement) {
        complete = false;
        unspecifiedGroups.push({ scope: group.scope, name: group.name });
        continue;
      }
      const bytes = group.entrySizeBytes * group.entryCount * placement.copies;
      projectedBytes += bytes;
      if (bytes > 0n) contributingGroups.push({ scope: group.scope, name: group.name });
    }
    const overcommitted = projectedBytes > node.budgetBytes;
    return {
      nodeId: node.id,
      budgetBytes: node.budgetBytes.toString(),
      projectedBytes: complete ? projectedBytes.toString() : null,
      status: !complete
        ? ('inconclusive' as const)
        : overcommitted
          ? ('overcommitted' as const)
          : ('within-budget' as const),
      contributingGroups: complete && overcommitted ? contributingGroups : [],
      unspecifiedGroups,
    };
  });

  return { nodes: projectedNodes, removedNodeAssignments, evidenceLevel: 'model_inferred' };
}
