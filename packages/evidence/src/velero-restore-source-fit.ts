/** Offline comparison of normalized Velero backup and restore namespace observations. */
export const VELERO_RESTORE_SOURCE_FIT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroRestoreSource {
  readonly file: string;
  readonly line: number;
}
export type VeleroNamespaceSelector =
  | {
      readonly mode: 'include';
      readonly included: readonly string[];
      readonly excluded: readonly string[];
    }
  | {
      readonly mode: 'exclude';
      readonly included: readonly string[];
      readonly excluded: readonly string[];
    }
  | {
      readonly mode: 'unsupported';
      readonly included: readonly string[];
      readonly excluded: readonly string[];
    };

export interface VeleroBackupObservation {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly name: string;
  readonly selectionComplete: boolean;
  readonly selection: VeleroNamespaceSelector;
  readonly source: VeleroRestoreSource;
}
export interface VeleroRestoreObservation {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly name: string;
  readonly backupNamespace: string;
  readonly backupName: string;
  readonly selectionComplete: boolean;
  readonly selection: VeleroNamespaceSelector;
  /** Original namespaces requested by this restore, before namespace mappings. */
  readonly namespaceMappings: Readonly<Record<string, string>>;
  readonly source: VeleroRestoreSource;
}
export interface VeleroRestoreSourceFitInput {
  readonly backups: readonly VeleroBackupObservation[];
  readonly restores: readonly VeleroRestoreObservation[];
}
export type VeleroRestoreSourceFitStatus = 'fit' | 'mismatch' | 'unknown';
export type VeleroRestoreSourceFitReason =
  | 'backup-omits-requested-namespace'
  | 'backup-manifest-unknown'
  | 'restore-selection-unknown'
  | 'conflicting-observation';
export interface VeleroRestoreSourceFitAssessment {
  readonly clusterId: string;
  readonly revision: string;
  readonly restoreNamespace: string;
  readonly restoreName: string;
  readonly backupNamespace: string;
  readonly backupName: string;
  readonly requestedNamespace: string;
  readonly mappedNamespace: string | null;
  readonly status: VeleroRestoreSourceFitStatus;
  readonly reason: VeleroRestoreSourceFitReason | null;
  readonly sources: readonly VeleroRestoreSource[];
  readonly evidenceLevel: 'model_inferred';
}
export interface VeleroRestoreSourceFitReport {
  readonly checkerVersion: typeof VELERO_RESTORE_SOURCE_FIT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroRestoreSourceFitAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Observations are caller-normalized and source locations are caller supplied; this helper does not authenticate cluster, revision, backup, restore, or provenance.',
  'Namespace selection is evaluated explicitly. Unsupported, incomplete, or absent backup manifests remain unknown; no Velero defaults are inferred.',
  'A fit means only that the selected backup declaration includes each requested original namespace. It does not show that a restore ran, data survived, recovery succeeded, or an objective was met.',
]);
const fail = (): never => {
  throw new Error('invalid normalized input');
};
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const dense = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) && Array.from({ length: v.length }, (_, i) => i in v).every(Boolean);
const id = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const backupKey = (
  v: Pick<VeleroBackupObservation, 'clusterId' | 'revision' | 'namespace' | 'name'>,
) => JSON.stringify([v.clusterId, v.revision, v.namespace, v.name]);
function validSource(v: unknown): v is VeleroRestoreSource {
  return (
    record(v) &&
    typeof v.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(v.file) &&
    Number.isSafeInteger(v.line) &&
    (v.line as number) > 0
  );
}
function selector(v: unknown): {
  mode: string;
  included: readonly string[];
  excluded: readonly string[];
} {
  if (
    !record(v) ||
    !['include', 'exclude', 'unsupported'].includes(String(v.mode)) ||
    !dense(v.included) ||
    !dense(v.excluded) ||
    v.included.length > ITEM_LIMIT ||
    v.excluded.length > ITEM_LIMIT
  )
    return fail();
  for (const entry of [...v.included, ...v.excluded]) if (!id(entry)) fail();
  return {
    mode: String(v.mode),
    included: [...new Set(v.included as string[])].sort(cmp),
    excluded: [...new Set(v.excluded as string[])].sort(cmp),
  };
}
function selected(s: ReturnType<typeof selector>, namespace: string): boolean | null {
  if (s.mode === 'unsupported') return null;
  const included = s.included.includes(namespace),
    excluded = s.excluded.includes(namespace);
  // Velero exclusions take precedence over inclusion declarations.
  if (excluded) return false;
  if (included) return true;
  return s.mode === 'include' ? false : true;
}
function sources(items: readonly VeleroRestoreSource[]): VeleroRestoreSource[] {
  const map = new Map(items.map((s) => [`${s.file}\0${s.line}`, { file: s.file, line: s.line }]));
  return [...map.values()].sort((a, b) => cmp(a.file, b.file) || a.line - b.line);
}

/** Checks whether each explicitly requested original namespace is in its referenced backup declaration. */
export function reviewVeleroRestoreSourceFit(
  input: VeleroRestoreSourceFitInput,
): VeleroRestoreSourceFitReport {
  if (
    !record(input) ||
    !dense(input.backups) ||
    !dense(input.restores) ||
    input.backups.length > ITEM_LIMIT ||
    input.restores.length > ITEM_LIMIT
  )
    return fail();
  const backups = input.backups.map((b) => {
    if (
      !record(b) ||
      !id(b.clusterId) ||
      !id(b.revision) ||
      !id(b.namespace) ||
      !id(b.name) ||
      typeof b.selectionComplete !== 'boolean' ||
      !validSource(b.source)
    )
      return fail();
    return { ...b, selection: selector(b.selection) };
  });
  const restores = input.restores.map((r) => {
    if (
      !record(r) ||
      !id(r.clusterId) ||
      !id(r.revision) ||
      !id(r.namespace) ||
      !id(r.name) ||
      !id(r.backupNamespace) ||
      !id(r.backupName) ||
      typeof r.selectionComplete !== 'boolean' ||
      !validSource(r.source) ||
      !record(r.namespaceMappings)
    )
      return fail();
    const sel = selector(r.selection);
    const mappings: Record<string, string> = {};
    for (const [from, to] of Object.entries(r.namespaceMappings)) {
      if (!id(from) || !id(to)) return fail();
      mappings[from] = to;
    }
    return { ...r, selection: sel, namespaceMappings: mappings };
  });
  let refs = 0;
  for (const r of restores)
    refs +=
      r.selection.included.length +
      r.selection.excluded.length +
      Object.keys(r.namespaceMappings).length;
  for (const b of backups) refs += b.selection.included.length + b.selection.excluded.length;
  if (refs > REF_LIMIT) return fail();

  const grouped = new Map<string, typeof backups>();
  for (const b of backups) {
    const k = backupKey(b);
    const list = grouped.get(k);
    if (list) list.push(b);
    else grouped.set(k, [b]);
  }
  const assessments: VeleroRestoreSourceFitAssessment[] = [];
  for (const r of restores) {
    const key = backupKey({
      clusterId: r.clusterId,
      revision: r.revision,
      namespace: r.backupNamespace,
      name: r.backupName,
    });
    const matches = grouped.get(key) ?? [];
    const b = matches[0];
    const duplicateConflict = matches.some(
      (x) =>
        JSON.stringify([x.selectionComplete, x.selection]) !==
        JSON.stringify([b?.selectionComplete, b?.selection]),
    );
    const requests = new Set(r.selection.included);
    for (const requestedNamespace of [...requests].sort(cmp)) {
      const restoreSelected = selected(r.selection, requestedNamespace);
      let status: VeleroRestoreSourceFitStatus = 'unknown';
      let reason: VeleroRestoreSourceFitReason | null = 'backup-manifest-unknown';
      if (!r.selectionComplete || restoreSelected !== true) reason = 'restore-selection-unknown';
      else if (matches.length === 0 || !b?.selectionComplete || b.selection.mode === 'unsupported')
        reason = 'backup-manifest-unknown';
      else if (duplicateConflict) reason = 'conflicting-observation';
      else {
        const backupSelected = selected(b.selection, requestedNamespace);
        if (backupSelected === true) {
          status = 'fit';
          reason = null;
        } else if (backupSelected === false) {
          status = 'mismatch';
          reason = 'backup-omits-requested-namespace';
        }
      }
      assessments.push({
        clusterId: r.clusterId,
        revision: r.revision,
        restoreNamespace: r.namespace,
        restoreName: r.name,
        backupNamespace: r.backupNamespace,
        backupName: r.backupName,
        requestedNamespace,
        mappedNamespace: r.namespaceMappings[requestedNamespace] ?? null,
        status,
        reason,
        sources: sources([r.source, ...matches.map((x) => x.source)]),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  assessments.sort((a, b) =>
    cmp(
      JSON.stringify([
        a.clusterId,
        a.revision,
        a.restoreNamespace,
        a.restoreName,
        a.backupNamespace,
        a.backupName,
        a.requestedNamespace,
      ]),
      JSON.stringify([
        b.clusterId,
        b.revision,
        b.restoreNamespace,
        b.restoreName,
        b.backupNamespace,
        b.backupName,
        b.requestedNamespace,
      ]),
    ),
  );
  return {
    checkerVersion: VELERO_RESTORE_SOURCE_FIT_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
