import type { VeleroRestoreHookSource as Source } from './velero-restore-hook-budget.js';

/** Offline comparison of retained hooks for one caller-normalized restore plan. */
export const VELERO_RESTORE_HOOK_NAMESPACE_FIT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const HOOK_LIMIT = 10000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]{1,256}$/;

interface ObjectRef {
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
  readonly source: Source;
}

interface NamespaceMapping {
  readonly sourceNamespace: string;
  readonly destinationNamespace: string;
  readonly source: Source;
}

interface Selector {
  /** Complete, finite set of selected namespaces. Null means unresolved. */
  readonly namespaces: readonly string[] | null;
  readonly otherCriteria: 'match' | 'no-match' | 'unknown';
  readonly source: Source;
}

interface RetainedHook {
  /** Stable declaration identity within this workload. Names may repeat. */
  readonly id: string;
  readonly name: string;
  readonly selectionPhase: 'source' | 'destination' | 'unknown';
  readonly baseline: Selector;
  readonly current: Selector;
}

interface Workload extends ObjectRef {
  readonly restoreSelection: 'included' | 'excluded' | 'unknown';
  readonly hooks: readonly RetainedHook[];
}

export interface VeleroRestoreHookNamespaceFitInput {
  readonly mappingsComplete: boolean;
  readonly mappings: readonly NamespaceMapping[];
  readonly workloads: readonly Workload[];
}

type Reason =
  | 'incomplete-mappings'
  | 'missing-mapping'
  | 'ambiguous-destination'
  | 'destination-collision'
  | 'unknown-restore-selection'
  | 'unknown-selection-phase'
  | 'unknown-baseline-selector'
  | 'unknown-current-selector';

export interface VeleroRestoreHookNamespaceAssessment {
  readonly workload: ObjectRef;
  readonly destination: ObjectRef | null;
  readonly hook: RetainedHook;
  readonly status:
    | 'lost-selection'
    | 'matches'
    | 'excluded'
    | 'not-previously-selected'
    | 'other-mismatch'
    | 'unknown';
  readonly uncertaintyReasons: readonly Reason[];
  readonly observedRestoreFailure: false;
  readonly evidenceLevel: 'static_tool';
}

export interface VeleroRestoreHookNamespaceFitReport {
  readonly checkerVersion: typeof VELERO_RESTORE_HOOK_NAMESPACE_FIT_VERSION;
  readonly assessments: readonly VeleroRestoreHookNamespaceAssessment[];
  readonly evidenceCeiling: 'static_tool';
}

function fail(): never {
  throw new Error('invalid normalized input');
}

const isRecord = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (value: unknown): boolean => typeof value === 'string' && ID_PATTERN.test(value);
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function checkArray(value: unknown, limit: number): void {
  if (!Array.isArray(value) || value.length > limit) fail();
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i)) fail();
}

function copySource(source: Source): Source {
  if (
    !isRecord(source) ||
    typeof source.file !== 'string' ||
    !PATH_PATTERN.test(source.file) ||
    !Number.isSafeInteger(source.line) ||
    source.line < 1
  )
    fail();
  return { file: source.file, line: source.line };
}

function objectKey(object: ObjectRef): string {
  return JSON.stringify([object.kind, object.namespace, object.name]);
}

function normalizeWorkloads(workloads: readonly Workload[]): Workload[] {
  checkArray(workloads, ITEM_LIMIT);
  const seen = new Set<string>();
  let hooksLeft = HOOK_LIMIT;
  let referencesLeft = 2 * HOOK_LIMIT;

  function selector(value: Selector): Selector {
    if (!isRecord(value) || !['match', 'no-match', 'unknown'].includes(value.otherCriteria)) fail();
    const { namespaces, otherCriteria } = value;
    if (namespaces !== null) {
      checkArray(namespaces, Math.min(ITEM_LIMIT, referencesLeft));
      referencesLeft -= namespaces.length;
      if (!namespaces.every(isId)) fail();
    }
    return {
      namespaces: namespaces === null ? null : [...new Set(namespaces)].sort(compareText),
      otherCriteria,
      source: copySource(value.source),
    };
  }

  return workloads
    .map((workload) => {
      if (
        !isRecord(workload) ||
        !isId(workload.kind) ||
        !isId(workload.namespace) ||
        !isId(workload.name) ||
        !['included', 'excluded', 'unknown'].includes(workload.restoreSelection)
      )
        fail();
      const key = objectKey(workload);
      if (seen.has(key)) fail();
      seen.add(key);
      checkArray(workload.hooks, hooksLeft);
      hooksLeft -= workload.hooks.length;
      const ids = new Set<string>();
      const hooks = workload.hooks.map((hook) => {
        if (
          !isRecord(hook) ||
          !isId(hook.id) ||
          ids.has(hook.id) ||
          !isId(hook.name) ||
          !['source', 'destination', 'unknown'].includes(hook.selectionPhase)
        )
          fail();
        ids.add(hook.id);
        return {
          id: hook.id,
          name: hook.name,
          selectionPhase: hook.selectionPhase,
          baseline: selector(hook.baseline),
          current: selector(hook.current),
        };
      });
      return {
        kind: workload.kind,
        namespace: workload.namespace,
        name: workload.name,
        source: copySource(workload.source),
        restoreSelection: workload.restoreSelection,
        hooks: hooks.sort((a, b) => compareText(a.id, b.id)),
      };
    })
    .sort((a, b) => compareText(objectKey(a), objectKey(b)));
}

function indexMappings(mappings: readonly NamespaceMapping[]) {
  checkArray(mappings, ITEM_LIMIT);
  const bySource = new Map<string, Map<string, Source>>();
  for (const mapping of mappings) {
    if (!isRecord(mapping) || !isId(mapping.sourceNamespace) || !isId(mapping.destinationNamespace))
      fail();
    const { sourceNamespace, destinationNamespace } = mapping;
    const destinations = bySource.get(sourceNamespace) ?? new Map<string, Source>();
    if (destinations.has(destinationNamespace)) fail();
    destinations.set(destinationNamespace, copySource(mapping.source));
    bySource.set(sourceNamespace, destinations);
  }
  return bySource;
}

function classify(
  workload: Workload,
  destination: ObjectRef | null,
  mappingReason: Reason | undefined,
  hook: RetainedHook,
): Pick<VeleroRestoreHookNamespaceAssessment, 'status' | 'uncertaintyReasons'> {
  if (workload.restoreSelection === 'excluded')
    return { status: 'excluded', uncertaintyReasons: [] };
  const { baseline, current, selectionPhase } = hook;
  const reasons: Reason[] = [];
  if (mappingReason) reasons.push(mappingReason);
  if (workload.restoreSelection === 'unknown') reasons.push('unknown-restore-selection');
  if (selectionPhase === 'unknown') reasons.push('unknown-selection-phase');
  if (!baseline.namespaces || baseline.otherCriteria === 'unknown')
    reasons.push('unknown-baseline-selector');
  if (!current.namespaces || current.otherCriteria === 'unknown')
    reasons.push('unknown-current-selector');
  if (reasons.length || !destination || !baseline.namespaces || !current.namespaces)
    return { status: 'unknown', uncertaintyReasons: reasons.sort(compareText) };

  if (baseline.otherCriteria !== 'match' || !baseline.namespaces.includes(workload.namespace))
    return { status: 'not-previously-selected', uncertaintyReasons: [] };
  const namespace = selectionPhase === 'source' ? workload.namespace : destination.namespace;
  if (current.otherCriteria === 'match' && current.namespaces.includes(namespace))
    return { status: 'matches', uncertaintyReasons: [] };

  // Only a fixed selector isolates the namespace change as the cause of the miss.
  const selected = current.namespaces;
  const unchanged =
    baseline.namespaces.length === selected.length &&
    baseline.namespaces.every((name, i) => name === selected[i]);
  const lost =
    selectionPhase === 'destination' &&
    namespace !== workload.namespace &&
    current.otherCriteria === 'match' &&
    unchanged;
  return { status: lost ? 'lost-selection' : 'other-mismatch', uncertaintyReasons: [] };
}

export function reviewVeleroRestoreHookNamespaceFit(
  input: VeleroRestoreHookNamespaceFitInput,
): VeleroRestoreHookNamespaceFitReport {
  if (!isRecord(input) || typeof input.mappingsComplete !== 'boolean') fail();
  const mappings = indexMappings(input.mappings);
  const workloads = normalizeWorkloads(input.workloads);

  const assessments: VeleroRestoreHookNamespaceAssessment[] = [];
  for (const workload of workloads) {
    const { hooks, restoreSelection, ...object } = workload;
    const candidates = mappings.get(object.namespace);
    const candidate = candidates?.entries().next().value;
    let destination: ObjectRef | null = null;
    let reason: Reason | undefined;
    if (!input.mappingsComplete) reason = 'incomplete-mappings';
    else if (!candidates || !candidate) reason = 'missing-mapping';
    else if (candidates.size > 1) reason = 'ambiguous-destination';
    else if (restoreSelection !== 'excluded') {
      const [namespace, source] = candidate;
      destination = { kind: object.kind, namespace, name: object.name, source };
      // Check only this destination, including potential occupants with no hooks.
      const collision = workloads.some(
        (other) =>
          other.namespace !== object.namespace &&
          other.kind === object.kind &&
          other.name === object.name &&
          other.restoreSelection !== 'excluded' &&
          mappings.get(other.namespace)?.has(namespace),
      );
      if (collision) reason = 'destination-collision';
    }
    for (const hook of hooks) {
      assessments.push({
        workload: object,
        destination,
        hook,
        ...classify(workload, destination, reason, hook),
        observedRestoreFailure: false,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    checkerVersion: VELERO_RESTORE_HOOK_NAMESPACE_FIT_VERSION,
    assessments,
    evidenceCeiling: 'static_tool',
  };
}
