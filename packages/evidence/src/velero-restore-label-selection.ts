/** Offline comparison of retained Velero restore label selectors against one backup inventory. */
export const VELERO_RESTORE_LABEL_SELECTION_VERSION = '1.0.0';

export interface VeleroRestoreIdentity {
  readonly clusterId: string;
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
  readonly backupUid: string;
}
export interface VeleroBackupIdentity {
  readonly clusterId: string;
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
}
export interface VeleroRestoreResourceRef {
  readonly namespace: string;
  readonly kind: string;
  readonly name: string;
  readonly uid: string;
}
export type VeleroLabelExpression =
  | { readonly key: string; readonly operator: 'In' | 'NotIn'; readonly values: readonly string[] }
  | {
      readonly key: string;
      readonly operator: 'Exists' | 'DoesNotExist';
      readonly values?: readonly never[];
    };
export interface VeleroLabelSelector {
  readonly matchLabels: Readonly<Record<string, string>>;
  readonly matchExpressions: readonly VeleroLabelExpression[];
}
export interface VeleroNamespaceFilter {
  readonly mode: 'include' | 'exclude';
  readonly namespaces: readonly string[];
}
export interface VeleroArchivedResource extends VeleroRestoreResourceRef {
  readonly labels: Readonly<Record<string, string>>;
}
export interface VeleroRestoreLabelSelectionInput {
  readonly baselineRestore: VeleroRestoreIdentity;
  readonly currentRestore: VeleroRestoreIdentity;
  readonly backup: VeleroBackupIdentity;
  readonly baselineSelector: VeleroLabelSelector;
  readonly currentSelector: VeleroLabelSelector;
  readonly baselineNamespaceFilter: VeleroNamespaceFilter;
  readonly currentNamespaceFilter: VeleroNamespaceFilter;
  readonly previouslyIncluded: readonly VeleroRestoreResourceRef[];
  readonly archivedResources: readonly VeleroArchivedResource[];
  readonly backupInventoryComplete: boolean;
}
export interface VeleroRestoreLabelSelectionReport {
  readonly checkerVersion: typeof VELERO_RESTORE_LABEL_SELECTION_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly status: 'complete' | 'incomplete' | 'inconclusive';
  readonly selectionLosses: readonly VeleroRestoreResourceRef[];
  readonly absentAtBackup: readonly VeleroRestoreResourceRef[];
  readonly limitations: readonly string[];
}
const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized and their restore, backup, prior-selection, labels, and completeness provenance is not authenticated.',
  'Only matchLabels and In, NotIn, Exists, and DoesNotExist expressions are evaluated; unsupported or malformed combinations make the comparison inconclusive.',
  'Results are model_inferred configuration evidence. No cluster is contacted and no restore or backup execution is established.',
]);
const fail = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const dense = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && v.every((_, i) => i in v);
const refKey = (r: VeleroRestoreResourceRef): string =>
  JSON.stringify([r.namespace, r.kind, r.name, r.uid]);
const identityKey = (r: VeleroRestoreIdentity): string =>
  JSON.stringify([r.clusterId, r.namespace, r.name, r.uid, r.backupUid]);
const sortRefs = (a: VeleroRestoreResourceRef, b: VeleroRestoreResourceRef): number =>
  cmp(a.namespace, b.namespace) || cmp(a.kind, b.kind) || cmp(a.name, b.name) || cmp(a.uid, b.uid);
function validRef(v: unknown): v is VeleroRestoreResourceRef {
  return isRecord(v) && id(v.namespace) && id(v.kind) && id(v.name) && id(v.uid);
}
function normalizeSelector(v: unknown): string {
  if (!isRecord(v) || !isRecord(v.matchLabels) || !dense(v.matchExpressions)) return fail();
  const labels: [string, string][] = [];
  for (const [k, value] of Object.entries(v.matchLabels)) {
    if (!id(k) || !id(value)) return fail();
    labels.push([k, value]);
  }
  labels.sort((a, b) => cmp(a[0], b[0]));
  const expressions: unknown[][] = [];
  for (const raw of v.matchExpressions) {
    if (!isRecord(raw) || !id(raw.key)) return fail();
    if (raw.operator === 'In' || raw.operator === 'NotIn') {
      if (!dense(raw.values) || raw.values.length === 0 || !raw.values.every(id)) return fail();
      expressions.push([raw.key, raw.operator, [...new Set(raw.values)].sort(cmp)]);
    } else if (raw.operator === 'Exists' || raw.operator === 'DoesNotExist') {
      if (raw.values !== undefined && (!dense(raw.values) || raw.values.length !== 0))
        return fail();
      expressions.push([raw.key, raw.operator, []]);
    } else return fail();
  }
  expressions.sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  if (new Set(expressions.map((e) => String(e[0]))).size !== expressions.length) return fail();
  if (labels.some(([k]) => expressions.some((e) => e[0] === k))) return fail();
  return JSON.stringify([labels, expressions]);
}
function matches(selector: VeleroLabelSelector, labels: Readonly<Record<string, string>>): boolean {
  const normalized = JSON.parse(normalizeSelector(selector)) as [string[][], unknown[][]];
  return (
    normalized[0].every(([key, value]) => labels[key] === value) &&
    normalized[1].every(([key, op, values]) => {
      const present = Object.hasOwn(labels, String(key));
      if (op === 'Exists') return present;
      if (op === 'DoesNotExist') return !present;
      const inValues = (values as string[]).includes(labels[String(key)] ?? '');
      return op === 'In' ? present && inValues : !present || !inValues;
    })
  );
}
function normalizedFilter(v: unknown): string {
  if (
    !isRecord(v) ||
    (v.mode !== 'include' && v.mode !== 'exclude') ||
    !dense(v.namespaces) ||
    !v.namespaces.every(id)
  )
    return fail();
  return JSON.stringify([v.mode, [...new Set(v.namespaces)].sort(cmp)]);
}
/** Reports only selector-caused omissions for the same retained restore and backup. */
export function reviewVeleroRestoreLabelSelection(
  input: VeleroRestoreLabelSelectionInput,
): VeleroRestoreLabelSelectionReport {
  if (
    !isRecord(input) ||
    !isRecord(input.baselineRestore) ||
    !isRecord(input.currentRestore) ||
    !isRecord(input.backup)
  )
    return fail();
  for (const item of [input.baselineRestore, input.currentRestore, input.backup]) {
    if (
      !id(item.clusterId) ||
      !id(item.namespace) ||
      !id(item.name) ||
      !id(item.uid) ||
      (item === input.baselineRestore && !id(item.backupUid)) ||
      (item === input.currentRestore && !id(item.backupUid))
    )
      return fail();
  }
  if (
    identityKey(input.baselineRestore) !== identityKey(input.currentRestore) ||
    typeof input.backupInventoryComplete !== 'boolean' ||
    !dense(input.previouslyIncluded) ||
    !dense(input.archivedResources) ||
    input.previouslyIncluded.length > 10000 ||
    input.archivedResources.length > 10000
  )
    return fail();
  if (
    input.baselineRestore.backupUid !== input.backup.uid ||
    input.currentRestore.backupUid !== input.backup.uid ||
    input.baselineRestore.clusterId !== input.backup.clusterId
  )
    return fail();
  let unsupported =
    normalizedFilter(input.baselineNamespaceFilter) !==
    normalizedFilter(input.currentNamespaceFilter);
  try {
    normalizeSelector(input.baselineSelector);
    normalizeSelector(input.currentSelector);
  } catch {
    unsupported = true;
  }
  const incomplete = !input.backupInventoryComplete;
  const archived = new Map<string, VeleroArchivedResource>();
  for (const raw of input.archivedResources) {
    if (
      !validRef(raw) ||
      !isRecord(raw.labels) ||
      Object.entries(raw.labels).some(([k, v]) => !id(k) || !id(v))
    )
      return fail();
    const key = refKey(raw);
    if (archived.has(key)) return fail();
    archived.set(key, raw);
  }
  const previous = new Map<string, VeleroRestoreResourceRef>();
  for (const raw of input.previouslyIncluded) {
    if (!validRef(raw)) return fail();
    previous.set(refKey(raw), {
      namespace: raw.namespace,
      kind: raw.kind,
      name: raw.name,
      uid: raw.uid,
    });
  }
  const losses: VeleroRestoreResourceRef[] = [];
  const absent: VeleroRestoreResourceRef[] = [];
  for (const [key, ref] of previous) {
    const resource = archived.get(key);
    if (!resource) {
      absent.push(ref);
      continue;
    }
    const ns = (filter: VeleroNamespaceFilter) =>
      filter.mode === 'include'
        ? filter.namespaces.includes(ref.namespace)
        : !filter.namespaces.includes(ref.namespace);
    if (
      !unsupported &&
      ns(input.baselineNamespaceFilter) &&
      ns(input.currentNamespaceFilter) &&
      matches(input.baselineSelector, resource.labels) &&
      !matches(input.currentSelector, resource.labels)
    )
      losses.push(ref);
  }
  losses.sort(sortRefs);
  absent.sort(sortRefs);
  return {
    checkerVersion: VELERO_RESTORE_LABEL_SELECTION_VERSION,
    evidenceLevel: 'model_inferred',
    status:
      unsupported || (incomplete && (losses.length > 0 || absent.length > 0))
        ? 'inconclusive'
        : incomplete
          ? 'incomplete'
          : 'complete',
    selectionLosses: unsupported ? [] : losses,
    absentAtBackup: absent,
    limitations: [...LIMITATIONS],
  };
}
