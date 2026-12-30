/** Offline comparison of caller-normalized Velero namespace selectors. */
export const VELERO_NAMESPACE_COVERAGE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const NAMESPACE_REF_LIMIT = 10000;

export type VeleroNamespaceSelectionMode = 'include' | 'exclude' | 'unsupported';

export interface VeleroNamespaceSchedule {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly name: string;
  readonly selectionMode: VeleroNamespaceSelectionMode;
  readonly extractionComplete: boolean;
  readonly includedNamespaces: readonly string[];
  readonly excludedNamespaces: readonly string[];
}

export interface RequiredVeleroNamespace {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
}

export interface VeleroNamespaceCoverageInput {
  readonly requiredNamespaces: readonly RequiredVeleroNamespace[];
  readonly schedules: readonly VeleroNamespaceSchedule[];
}

export interface VeleroScheduleCoordinate {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly name: string;
}

export type VeleroNamespaceCoverageStatus = 'selected' | 'excluded' | 'unknown';
export type VeleroScheduleConflictReason =
  | 'selection-mode-mismatch'
  | 'extraction-completeness-mismatch'
  | 'included-namespaces-mismatch'
  | 'excluded-namespaces-mismatch';

export interface VeleroScheduleConflict extends VeleroScheduleCoordinate {
  readonly reasons: readonly VeleroScheduleConflictReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroNamespaceAssessment extends RequiredVeleroNamespace {
  readonly status: VeleroNamespaceCoverageStatus;
  readonly selectedSchedules: readonly VeleroScheduleCoordinate[];
  readonly excludedSchedules: readonly VeleroScheduleCoordinate[];
  readonly unknownSchedules: readonly VeleroScheduleCoordinate[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroNamespaceCoverageReport {
  readonly checkerVersion: typeof VELERO_NAMESPACE_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly VeleroNamespaceAssessment[];
  readonly conflicts: readonly VeleroScheduleConflict[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized declarations; this helper does not parse manifests or authenticate cluster, revision, schedule, or requirement provenance.',
  'Only explicit namespace membership is evaluated. An unlisted namespace in exclude mode is not presumed selected, and product defaults are not inferred.',
  'Unsupported selectors, incomplete extraction, and contradictory declarations remain unknown.',
  'Results are model_inferred configuration observations; they do not establish that backups executed, succeeded, or restored.',
]);

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isDenseArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
};
const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);

function scopeKey(value: RequiredVeleroNamespace): string {
  return `${value.clusterId}\0${value.revision}\0${value.namespace}`;
}
function scheduleKey(value: VeleroScheduleCoordinate): string {
  return `${value.clusterId}\0${value.revision}\0${value.namespace}\0${value.name}`;
}
function compareScope(a: RequiredVeleroNamespace, b: RequiredVeleroNamespace): number {
  return compareText(scopeKey(a), scopeKey(b));
}
function compareCoordinate(a: VeleroScheduleCoordinate, b: VeleroScheduleCoordinate): number {
  return compareText(scheduleKey(a), scheduleKey(b));
}
function normalizeSet(value: unknown): { values: readonly string[]; key: string; count: number } {
  if (!isDenseArray(value) || value.length > ITEM_LIMIT) return fail();
  const set = new Set<string>();
  for (const item of value) {
    if (!isIdentifier(item)) return fail();
    set.add(item);
  }
  const values = [...set].sort(compareText);
  return { values, key: JSON.stringify(values), count: value.length };
}

interface NormalizedSchedule {
  readonly coordinate: VeleroScheduleCoordinate;
  readonly mode: VeleroNamespaceSelectionMode;
  readonly complete: boolean;
  readonly included: readonly string[];
  readonly excluded: readonly string[];
  readonly key: string;
}

/** Compares required namespace declarations only within their exact cluster and revision. */
export function reviewVeleroNamespaceCoverage(
  input: VeleroNamespaceCoverageInput,
): VeleroNamespaceCoverageReport {
  if (!isRecord(input) || !isDenseArray(input.requiredNamespaces) || !isDenseArray(input.schedules))
    return fail();
  if (input.requiredNamespaces.length > ITEM_LIMIT || input.schedules.length > ITEM_LIMIT)
    return fail();

  const required: RequiredVeleroNamespace[] = [];
  const requiredKeys = new Set<string>();
  for (const item of input.requiredNamespaces) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.clusterId) ||
      !isIdentifier(item.revision) ||
      !isIdentifier(item.namespace)
    )
      return fail();
    const normalized = {
      clusterId: item.clusterId,
      revision: item.revision,
      namespace: item.namespace,
    };
    const key = scopeKey(normalized);
    if (requiredKeys.has(key)) return fail();
    requiredKeys.add(key);
    required.push(normalized);
  }
  required.sort(compareScope);

  const buckets = new Map<string, NormalizedSchedule[]>();
  let refs = 0;
  for (const item of input.schedules) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.clusterId) ||
      !isIdentifier(item.revision) ||
      !isIdentifier(item.namespace) ||
      !isIdentifier(item.name)
    )
      return fail();
    if (
      item.selectionMode !== 'include' &&
      item.selectionMode !== 'exclude' &&
      item.selectionMode !== 'unsupported'
    )
      return fail();
    if (typeof item.extractionComplete !== 'boolean') return fail();
    const included = normalizeSet(item.includedNamespaces);
    const excluded = normalizeSet(item.excludedNamespaces);
    refs += included.count + excluded.count;
    if (refs > NAMESPACE_REF_LIMIT) return fail();
    const coordinate = {
      clusterId: item.clusterId,
      revision: item.revision,
      namespace: item.namespace,
      name: item.name,
    };
    const mode = item.selectionMode;
    const complete = item.extractionComplete;
    const normalized: NormalizedSchedule = {
      coordinate,
      mode,
      complete,
      included: included.values,
      excluded: excluded.values,
      key: JSON.stringify([mode, complete, included.key, excluded.key]),
    };
    const key = scheduleKey(coordinate);
    const list = buckets.get(key);
    if (list) list.push(normalized);
    else buckets.set(key, [normalized]);
  }

  const selected = new Map<string, VeleroScheduleCoordinate[]>();
  const excluded = new Map<string, VeleroScheduleCoordinate[]>();
  const uncertain = new Map<string, VeleroScheduleCoordinate[]>();
  const conflicts: VeleroScheduleConflict[] = [];
  const push = (
    map: Map<string, VeleroScheduleCoordinate[]>,
    key: string,
    value: VeleroScheduleCoordinate,
  ) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };

  for (const records of buckets.values()) {
    const first = records[0]!;
    const scope = { clusterId: first.coordinate.clusterId, revision: first.coordinate.revision };
    const sameScopeRequirements = required.filter(
      (r) => r.clusterId === scope.clusterId && r.revision === scope.revision,
    );
    const reasons: VeleroScheduleConflictReason[] = [];
    if (records.some((r) => r.mode !== first.mode)) reasons.push('selection-mode-mismatch');
    if (records.some((r) => r.complete !== first.complete))
      reasons.push('extraction-completeness-mismatch');
    if (records.some((r) => r.key && JSON.stringify(r.included) !== JSON.stringify(first.included)))
      reasons.push('included-namespaces-mismatch');
    if (records.some((r) => JSON.stringify(r.excluded) !== JSON.stringify(first.excluded)))
      reasons.push('excluded-namespaces-mismatch');

    if (reasons.length) {
      conflicts.push({
        ...first.coordinate,
        reasons: reasons.sort(compareText),
        evidenceLevel: 'model_inferred',
      });
      const mentioned = new Set(records.flatMap((r) => [...r.included, ...r.excluded]));
      for (const req of sameScopeRequirements) {
        if (
          mentioned.has(req.namespace) ||
          records.some((r) => r.mode === 'unsupported' || !r.complete)
        )
          push(uncertain, scopeKey(req), first.coordinate);
      }
      continue;
    }

    for (const req of sameScopeRequirements) {
      const key = scopeKey(req);
      const isIncluded = first.included.includes(req.namespace);
      const isExcluded = first.excluded.includes(req.namespace);
      if (isIncluded && isExcluded) push(uncertain, key, first.coordinate);
      else if (isExcluded) push(excluded, key, first.coordinate);
      else if (first.mode === 'unsupported' || !first.complete)
        push(uncertain, key, first.coordinate);
      else if (first.mode === 'include' && isIncluded) push(selected, key, first.coordinate);
      else if (first.mode === 'exclude' && isIncluded) push(selected, key, first.coordinate);
      else if (first.mode === 'exclude') push(uncertain, key, first.coordinate);
    }
  }

  conflicts.sort(compareCoordinate);
  const assessments = required.map((req): VeleroNamespaceAssessment => {
    const key = scopeKey(req);
    const selectedSchedules = [...(selected.get(key) ?? [])].sort(compareCoordinate);
    const excludedSchedules = [...(excluded.get(key) ?? [])].sort(compareCoordinate);
    const unknownSchedules = [...(uncertain.get(key) ?? [])].sort(compareCoordinate);
    const status: VeleroNamespaceCoverageStatus = selectedSchedules.length
      ? 'selected'
      : unknownSchedules.length
        ? 'unknown'
        : excludedSchedules.length
          ? 'excluded'
          : 'unknown';
    return {
      ...req,
      status,
      selectedSchedules,
      excludedSchedules,
      unknownSchedules,
      evidenceLevel: 'model_inferred',
    };
  });
  return {
    checkerVersion: VELERO_NAMESPACE_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
    conflicts,
    limitations: [...LIMITATIONS],
  };
}
