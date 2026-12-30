import { VIEW_NAMES, type ProjectInventory } from './project-additions.js';

type View = ProjectInventory['views'][number];
type ViewInventorySnapshot = Readonly<{
  projectId: string;
  complete: boolean;
  views: readonly View[];
}>;
type ViewProposal = Readonly<{ kind: string; name?: string }>;
type Discrepancy = Readonly<{
  kind:
    | 'observation_incomplete'
    | 'inventory_invalid'
    | 'replaced'
    | 'renamed'
    | 'disappeared'
    | 'settings_changed'
    | 'settings_unverified'
    | 'proposed_view_missing';
  viewId?: string;
  name?: string;
}>;

const MAX_SETTINGS_DEPTH = 12;
const MAX_SETTINGS_NODES = 1_000;
const MAX_SETTINGS_BYTES = 16_384;
const MAX_SETTINGS_STRING = 4_096;

function validString(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

function canonicalJson(value: unknown): string | undefined {
  let nodes = 0;
  const visit = (item: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > MAX_SETTINGS_NODES || depth > MAX_SETTINGS_DEPTH) throw new Error('unbounded');
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'string') {
      if (item.length > MAX_SETTINGS_STRING) throw new Error('unbounded');
      return item;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new Error('unsupported');
      return item;
    }
    if (Array.isArray(item)) {
      const result: unknown[] = [];
      for (let index = 0; index < item.length; index += 1) {
        if (!Object.hasOwn(item, index)) throw new Error('unsupported');
        result.push(visit(item[index], depth + 1));
      }
      if (
        Object.getOwnPropertySymbols(item).length > 0 ||
        Object.keys(item).some(
          (key) => !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length,
        )
      )
        throw new Error('unsupported');
      return result;
    }
    if (typeof item === 'object' && Object.getPrototypeOf(item) === Object.prototype) {
      const record = item as Record<string, unknown>;
      if (Object.getOwnPropertySymbols(item).length > 0) throw new Error('unsupported');
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const key of Object.keys(record).sort()) {
        if (key.length > MAX_SETTINGS_STRING) throw new Error('unbounded');
        result[key] = visit(record[key], depth + 1);
      }
      return result;
    }
    throw new Error('unsupported');
  };
  try {
    const serialized = JSON.stringify(visit(value, 0));
    return new TextEncoder().encode(serialized).byteLength <= MAX_SETTINGS_BYTES
      ? serialized
      : undefined;
  } catch {
    return undefined;
  }
}

function indexViews(
  views: readonly View[],
): { byId: Map<string, View>; byName: Map<string, View> } | undefined {
  if (!Array.isArray(views) || views.length > 500) return undefined;
  const byId = new Map<string, View>();
  const byName = new Map<string, View>();
  for (const view of views) {
    if (
      !view ||
      !validString(view.id) ||
      !validString(view.name) ||
      byId.has(view.id) ||
      byName.has(view.name)
    )
      return undefined;
    byId.set(view.id, view);
    byName.set(view.name, view);
  }
  return { byId, byName };
}

/** Compare complete offline Project view snapshots without returning settings values. */
export function verifyDefaultViewPreservation(
  before: ViewInventorySnapshot,
  after: ViewInventorySnapshot,
  proposals: readonly ViewProposal[],
) {
  if (!before || !after || before.projectId !== after.projectId)
    throw new Error('Project inventory binding mismatch');
  if (!Array.isArray(proposals)) throw new Error('invalid view proposals');
  const proposedNames = proposals
    .filter((operation) => operation?.kind === 'create_view')
    .map((operation) => operation.name);
  if (
    proposedNames.some(
      (name) =>
        typeof name !== 'string' || !VIEW_NAMES.includes(name as (typeof VIEW_NAMES)[number]),
    ) ||
    new Set(proposedNames).size !== proposedNames.length
  )
    throw new Error('invalid view proposals');

  const discrepancies: Discrepancy[] = [];
  if (before.complete !== true || after.complete !== true) {
    discrepancies.push({ kind: 'observation_incomplete' });
    return { status: 'incomplete' as const, discrepancies };
  }
  const oldViews = indexViews(before.views);
  const newViews = indexViews(after.views);
  if (!oldViews || !newViews) {
    discrepancies.push({ kind: 'inventory_invalid' });
    return { status: 'incomplete' as const, discrepancies };
  }

  for (const oldView of before.views) {
    const sameId = newViews.byId.get(oldView.id);
    if (!sameId) {
      const sameName = newViews.byName.get(oldView.name);
      discrepancies.push(
        sameName
          ? { kind: 'replaced', viewId: oldView.id, name: oldView.name }
          : { kind: 'disappeared', viewId: oldView.id, name: oldView.name },
      );
      continue;
    }
    if (sameId.name !== oldView.name) {
      discrepancies.push({ kind: 'renamed', viewId: oldView.id, name: oldView.name });
      continue;
    }
    const oldSettings = canonicalJson(oldView.settings);
    const newSettings = canonicalJson(sameId.settings);
    if (oldSettings === undefined || newSettings === undefined)
      discrepancies.push({ kind: 'settings_unverified', viewId: oldView.id, name: oldView.name });
    else if (oldSettings !== newSettings)
      discrepancies.push({ kind: 'settings_changed', viewId: oldView.id, name: oldView.name });
  }
  for (const name of proposedNames)
    if (!newViews.byName.has(name)) discrepancies.push({ kind: 'proposed_view_missing', name });

  return {
    status: discrepancies.length ? ('discrepancies' as const) : ('verified' as const),
    discrepancies,
  };
}
