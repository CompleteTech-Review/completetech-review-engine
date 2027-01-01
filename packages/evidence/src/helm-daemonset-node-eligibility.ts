import { projectHelmRenderInventory } from './helm-render-inventory.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type Node = { readonly id: string; readonly labels: Readonly<Record<string, string>> };
type Workload = {
  readonly apiVersion: string;
  readonly kind: 'DaemonSet';
  readonly name: string;
  readonly namespace?: string;
  readonly source: { readonly templatePath: string; readonly documentIndex: number };
  readonly nodeSelector: Readonly<Record<string, string>>;
  readonly unsupportedPlacement?: boolean;
};
type Render = InventoryInput & { readonly workloads: readonly Workload[] };
const LIMIT = 10000;
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(v);
const pathValid = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const workloadId = (w: Workload) =>
  JSON.stringify([w.apiVersion, w.kind, w.namespace ?? null, w.name]);
function validLabels(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const entries = Object.entries(value);
  if (
    entries.length > LIMIT ||
    entries.some(([k, v]) => !identifier(k) || typeof v !== 'string' || v.length > 256)
  )
    throw new Error('invalid normalized input');
  return Object.fromEntries(entries) as Record<string, string>;
}

/** Compares equality-only DaemonSet nodeSelector membership against one caller-owned node snapshot. */
export function compareHelmDaemonSetNodeEligibility(input: {
  readonly before: Render;
  readonly after: Render;
  readonly inventory: { readonly complete: boolean; readonly nodes: readonly Node[] };
}) {
  if (
    !input ||
    !input.inventory ||
    !Array.isArray(input.inventory.nodes) ||
    input.inventory.nodes.length > LIMIT ||
    typeof input.inventory.complete !== 'boolean'
  )
    throw new Error('invalid normalized input');
  const nodeIds = new Set<string>();
  const nodes = input.inventory.nodes
    .map((node) => {
      if (!node || !identifier(node.id) || nodeIds.has(node.id))
        throw new Error('invalid normalized input');
      nodeIds.add(node.id);
      return { id: node.id, labels: validLabels(node.labels) };
    })
    .sort((a, b) => compare(a.id, b.id));
  const beforeInventory = projectHelmRenderInventory(input.before);
  const afterInventory = projectHelmRenderInventory(input.after);
  const base = {
    beforeRevision: beforeInventory.renderRevision,
    afterRevision: afterInventory.renderRevision,
    evidenceLevel: 'static_tool' as const,
    evidenceScope: 'selector matching only' as const,
  };
  if (
    !input.inventory.complete ||
    beforeInventory.completeness !== 'complete' ||
    afterInventory.completeness !== 'complete'
  )
    return {
      ...base,
      status: 'inconclusive' as const,
      comparisons: [],
      diagnostics: [
        { code: 'inventory-or-render-incomplete', evidenceLevel: 'static_tool' as const },
      ],
    };
  const validate = (render: Render, projected: ReturnType<typeof projectHelmRenderInventory>) => {
    if (!Array.isArray(render.workloads) || render.workloads.length > LIMIT)
      throw new Error('invalid normalized input');
    const resources = new Set(
      projected.resources
        .filter((r) => r.kind === 'DaemonSet')
        .map((r) =>
          JSON.stringify([
            [r.apiVersion, r.kind, r.name, r.namespace ?? null],
            [r.source.templatePath, r.source.documentIndex],
          ]),
        ),
    );
    const seen = new Set<string>();
    for (const w of render.workloads) {
      if (
        !w ||
        !identifier(w.apiVersion) ||
        w.kind !== 'DaemonSet' ||
        !identifier(w.name) ||
        (w.namespace !== undefined && !identifier(w.namespace)) ||
        !w.source ||
        !pathValid(w.source.templatePath) ||
        !Number.isSafeInteger(w.source.documentIndex) ||
        w.source.documentIndex < 0 ||
        (typeof w.unsupportedPlacement !== 'boolean' && w.unsupportedPlacement !== undefined)
      )
        throw new Error('invalid normalized input');
      const id = workloadId(w);
      const source = JSON.stringify([
        [w.apiVersion, w.kind, w.name, w.namespace ?? null],
        [w.source.templatePath, w.source.documentIndex],
      ]);
      if (seen.has(id) || !resources.has(source)) throw new Error('invalid normalized input');
      seen.add(id);
      validLabels(w.nodeSelector);
    }
    return render.workloads;
  };
  const before = validate(input.before, beforeInventory);
  const after = validate(input.after, afterInventory);
  const beforeById = new Map(before.map((w) => [workloadId(w), w]));
  const afterById = new Map(after.map((w) => [workloadId(w), w]));
  const ids = [...new Set([...beforeById.keys(), ...afterById.keys()])].sort(compare);
  const comparisons = ids.map((id) => {
    const oldW = beforeById.get(id);
    const newW = afterById.get(id);
    const w = newW ?? oldW!;
    const provenance = {
      apiVersion: w.apiVersion,
      kind: w.kind,
      name: w.name,
      ...(w.namespace === undefined ? {} : { namespace: w.namespace }),
      templatePath: w.source.templatePath,
      documentIndex: w.source.documentIndex,
    };
    if (!oldW || !newW || oldW.unsupportedPlacement || newW.unsupportedPlacement)
      return {
        workload: provenance,
        status: 'inconclusive' as const,
        lostNodeIds: [],
        gainedNodeIds: [],
        newlyUnmatchedKeys: [],
      };
    const oldSelector = validLabels(oldW.nodeSelector);
    const newSelector = validLabels(newW.nodeSelector);
    const matches = (n: Node, selector: Record<string, string>) =>
      Object.entries(selector).every(
        ([key, value]) => Object.hasOwn(n.labels, key) && n.labels[key] === value,
      );
    const oldEligible = new Set(nodes.filter((n) => matches(n, oldSelector)).map((n) => n.id));
    const newEligible = new Set(nodes.filter((n) => matches(n, newSelector)).map((n) => n.id));
    const lostNodeIds = [...oldEligible].filter((x) => !newEligible.has(x)).sort(compare);
    const gainedNodeIds = [...newEligible].filter((x) => !oldEligible.has(x)).sort(compare);
    const oldUnmatched = new Set(
      Object.keys(oldSelector).filter((k) => !nodes.some((n) => Object.hasOwn(n.labels, k))),
    );
    const newlyUnmatchedKeys = Object.keys(newSelector)
      .filter((k) => !oldUnmatched.has(k) && !nodes.some((n) => Object.hasOwn(n.labels, k)))
      .sort(compare);
    return {
      workload: provenance,
      status: 'complete' as const,
      lostNodeIds,
      gainedNodeIds,
      newlyUnmatchedKeys,
    };
  });
  return {
    ...base,
    status: comparisons.some((x) => x.status === 'inconclusive')
      ? ('inconclusive' as const)
      : ('complete' as const),
    comparisons,
    diagnostics: [],
  };
}
