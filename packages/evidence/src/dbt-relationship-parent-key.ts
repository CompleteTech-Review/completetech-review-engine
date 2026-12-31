const ITEM_LIMIT = 5000;
const ID_LIMIT = 512;
const COLUMN_LIMIT = 512;

export interface DbtRelationshipParentKeyNode {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly depends_on?: { readonly nodes?: readonly string[] };
  readonly test_metadata?: {
    readonly name?: string;
    readonly kwargs?: Readonly<Record<string, unknown>>;
  };
  readonly child_model_id?: string;
  readonly column_name?: string;
  readonly config?: { readonly enabled?: boolean; readonly where?: unknown };
}

export interface DbtRelationshipParentKeyManifest {
  readonly complete: boolean;
  readonly nodes: readonly DbtRelationshipParentKeyNode[];
}

export interface DbtRelationshipParentKeyFinding {
  readonly relationship_test_id: string;
  readonly child_model_id: string;
  readonly child_column: string;
  readonly parent_model_id: string;
  readonly parent_column: string;
  readonly replacement_test_ids: readonly string[];
  readonly status: 'lost' | 'preserved';
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtRelationshipParentKeyUncomparable {
  readonly relationship_test_id?: string;
  readonly reason:
    | 'incomplete-before-manifest'
    | 'incomplete-after-manifest'
    | 'relationship-missing-after'
    | 'relationship-retargeted'
    | 'ambiguous-relationship-target'
    | 'unsupported-relationship-test'
    | 'disabled-relationship-test'
    | 'filtered-relationship-test'
    | 'disabled-uniqueness-test'
    | 'filtered-uniqueness-test'
    | 'ambiguous-uniqueness-test'
    | 'unsupported-uniqueness-test'
    | 'parent-model-missing'
    | 'parent-column-missing';
  readonly node_id?: string;
  readonly model_id?: string;
  readonly column_name?: string;
}

/** Compare normalized dbt relationship and uniqueness declarations; never runs dbt or SQL. */
export function compareDbtRelationshipParentKey(input: {
  readonly before: DbtRelationshipParentKeyManifest;
  readonly after: DbtRelationshipParentKeyManifest;
}): {
  readonly validatorVersion: '1.0.0';
  readonly findings: readonly DbtRelationshipParentKeyFinding[];
  readonly uncomparable: readonly DbtRelationshipParentKeyUncomparable[];
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt relationship parent key input');
  const idOk = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= ID_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(v) &&
    v.split('/').every((part) => part && part !== '.' && part !== '..');
  const columnOk = (v: unknown): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= COLUMN_LIMIT;
  const validate = (manifest: DbtRelationshipParentKeyManifest) => {
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      typeof manifest.complete !== 'boolean' ||
      !Array.isArray(manifest.nodes) ||
      manifest.nodes.length > ITEM_LIMIT
    )
      throw invalid();
    const nodes = new Map<string, DbtRelationshipParentKeyNode>();
    for (const node of manifest.nodes) {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !idOk(node.unique_id) ||
        !node.resource_type ||
        typeof node.resource_type !== 'string' ||
        nodes.has(node.unique_id)
      )
        throw invalid();
      if (
        node.depends_on !== undefined &&
        (!node.depends_on ||
          typeof node.depends_on !== 'object' ||
          Array.isArray(node.depends_on) ||
          (node.depends_on.nodes !== undefined &&
            (!Array.isArray(node.depends_on.nodes) ||
              node.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
              new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length)))
      )
        throw invalid();
      nodes.set(node.unique_id, node);
    }
    return nodes;
  };
  if (!input || typeof input !== 'object') throw invalid();
  const before = validate(input.before);
  const after = validate(input.after);
  const uncomparable: DbtRelationshipParentKeyUncomparable[] = [];
  const findings: DbtRelationshipParentKeyFinding[] = [];
  if (!input.before.complete) uncomparable.push({ reason: 'incomplete-before-manifest' });
  if (!input.after.complete) uncomparable.push({ reason: 'incomplete-after-manifest' });

  const relationship = (
    node: DbtRelationshipParentKeyNode,
    nodes: Map<string, DbtRelationshipParentKeyNode>,
  ) => {
    if (node.resource_type !== 'test' || node.test_metadata?.name !== 'relationships')
      return undefined;
    if (node.config?.enabled === false) return { issue: 'disabled-relationship-test' as const };
    if (node.config?.where !== undefined && node.config.where !== null && node.config.where !== '')
      return { issue: 'filtered-relationship-test' as const };
    const child = node.child_model_id;
    const col = node.column_name;
    const deps = node.depends_on?.nodes;
    const kwargs = node.test_metadata.kwargs;
    const parentIds =
      deps?.filter((id) => id !== child && nodes.get(id)?.resource_type === 'model') ?? [];
    if (
      !idOk(child) ||
      nodes.get(child)?.resource_type !== 'model' ||
      !columnOk(col) ||
      !kwargs ||
      !columnOk(kwargs.field) ||
      parentIds.length !== 1
    )
      return { issue: 'ambiguous-relationship-target' as const };
    if (kwargs.to === undefined || (typeof kwargs.to !== 'string' && !idOk(kwargs.to)))
      return { issue: 'unsupported-relationship-test' as const };
    return { child, childColumn: col, parent: parentIds[0]!, parentColumn: kwargs.field };
  };
  const keyCandidates = (
    nodes: Map<string, DbtRelationshipParentKeyNode>,
    modelId: string,
    column: string,
    report: boolean,
  ) => {
    const matches: DbtRelationshipParentKeyNode[] = [];
    for (const node of nodes.values()) {
      if (node.resource_type !== 'test' || !node.depends_on?.nodes?.includes(modelId)) continue;
      const args = node.test_metadata?.kwargs;
      const declaredColumn =
        node.test_metadata?.name === 'unique' ? args?.column_name : node.column_name;
      if (declaredColumn !== column) continue;
      if (node.test_metadata?.name !== 'unique' || args?.column_name !== column) {
        if (report)
          uncomparable.push({
            reason: 'unsupported-uniqueness-test',
            node_id: node.unique_id,
            model_id: modelId,
            column_name: column,
          });
        continue;
      }
      if (node.config?.enabled === false) {
        if (report)
          uncomparable.push({
            reason: 'disabled-uniqueness-test',
            node_id: node.unique_id,
            model_id: modelId,
            column_name: column,
          });
        continue;
      }
      if (
        node.config?.where !== undefined &&
        node.config.where !== null &&
        node.config.where !== ''
      ) {
        if (report)
          uncomparable.push({
            reason: 'filtered-uniqueness-test',
            node_id: node.unique_id,
            model_id: modelId,
            column_name: column,
          });
        continue;
      }
      matches.push(node);
    }
    return matches;
  };

  for (const [id, old] of before) {
    if (old.resource_type !== 'test') continue;
    if (old.test_metadata?.name !== 'relationships') {
      if (old.child_model_id !== undefined)
        uncomparable.push({ relationship_test_id: id, reason: 'unsupported-relationship-test' });
      continue;
    }
    const prior = relationship(old, before);
    if ('issue' in prior!) {
      uncomparable.push({ relationship_test_id: id, reason: prior!.issue });
      continue;
    }
    const current = after.get(id);
    if (
      !current ||
      current.resource_type !== 'test' ||
      current.test_metadata?.name !== 'relationships'
    ) {
      uncomparable.push({ relationship_test_id: id, reason: 'relationship-missing-after' });
      continue;
    }
    const next = relationship(current, after);
    if ('issue' in next!) {
      uncomparable.push({ relationship_test_id: id, reason: next!.issue });
      continue;
    }
    if (
      prior!.child !== next!.child ||
      prior!.childColumn !== next!.childColumn ||
      prior!.parent !== next!.parent ||
      prior!.parentColumn !== next!.parentColumn
    ) {
      uncomparable.push({ relationship_test_id: id, reason: 'relationship-retargeted' });
      continue;
    }
    if (!input.before.complete || !input.after.complete) continue;
    const originalKeys = keyCandidates(before, next!.parent, next!.parentColumn, true);
    if (originalKeys.length !== 1) {
      const alreadyExplained = uncomparable.some(
        (item) =>
          item.model_id === next!.parent &&
          item.column_name === next!.parentColumn &&
          item.reason.endsWith('-uniqueness-test'),
      );
      if (!alreadyExplained || originalKeys.length > 1)
        uncomparable.push({
          relationship_test_id: id,
          reason:
            originalKeys.length > 1 ? 'ambiguous-uniqueness-test' : 'unsupported-uniqueness-test',
          model_id: next!.parent,
          column_name: next!.parentColumn,
        });
      continue;
    }
    const parent = after.get(next!.parent);
    if (!parent || parent.resource_type !== 'model') {
      uncomparable.push({
        relationship_test_id: id,
        reason: 'parent-model-missing',
        model_id: next!.parent,
      });
      continue;
    }
    const candidates = keyCandidates(after, next!.parent, next!.parentColumn, true);
    if (candidates.length > 1) {
      uncomparable.push({
        relationship_test_id: id,
        reason: 'ambiguous-uniqueness-test',
        model_id: next!.parent,
        column_name: next!.parentColumn,
      });
      continue;
    }
    const replaced = candidates.length === 1 ? [candidates[0]!.unique_id] : [];
    findings.push({
      relationship_test_id: id,
      child_model_id: next!.child,
      child_column: next!.childColumn,
      parent_model_id: next!.parent,
      parent_column: next!.parentColumn,
      replacement_test_ids: replaced,
      status: replaced.length ? 'preserved' : 'lost',
      evidenceLevel: 'model_inferred',
    });
  }
  const unique = new Map<string, DbtRelationshipParentKeyUncomparable>();
  for (const item of uncomparable) unique.set(JSON.stringify(item), item);
  return {
    validatorVersion: '1.0.0',
    findings,
    uncomparable: [...unique.values()],
    evidenceLevel: 'model_inferred',
  };
}
