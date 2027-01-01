type Resource = {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};

type Source = {
  readonly path: string;
  readonly resource: Resource;
};

type WorkloadKind = 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'ReplicaSet';

export type HelmSelectorBroadeningServiceType =
  'ClusterIP' | 'NodePort' | 'LoadBalancer' | 'ExternalName';

export type HelmSelectorBroadeningService = Source & {
  readonly type?: HelmSelectorBroadeningServiceType;
  readonly selector: Readonly<Record<string, string>>;
};

export type HelmSelectorBroadeningWorkload = Source & {
  readonly templateLabels: Readonly<Record<string, string>>;
};

export type HelmSelectorBroadeningSnapshot = {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly effectiveNamespace: string;
  readonly services: readonly HelmSelectorBroadeningService[];
  readonly workloads: readonly HelmSelectorBroadeningWorkload[];
};

export type LabelDelta = {
  readonly removed: Readonly<Record<string, string>>;
  readonly added: Readonly<Record<string, string>>;
  readonly changed: Readonly<Record<string, { readonly before: string; readonly after: string }>>;
};

export type RetainedWorkloadMatch = {
  readonly kind: WorkloadKind;
  readonly name: string;
  readonly namespace: string;
  readonly beforeSource: Source;
  readonly afterSource: Source;
  readonly labelsChanged: boolean;
  readonly labelDelta: LabelDelta;
};

export type NewlyMatchedWorkload = {
  readonly kind: WorkloadKind;
  readonly name: string;
  readonly namespace: string;
  readonly beforeSource?: Source;
  readonly afterSource: Source;
  readonly isNewWorkload: boolean;
  readonly labelsChanged: boolean;
  readonly labelDelta?: LabelDelta;
};

export type HelmServiceSelectorBroadeningFinding = {
  readonly code: 'service-selector-broadened';
  readonly service: {
    readonly name: string;
    readonly namespace: string;
    readonly beforeSource: Source;
    readonly afterSource: Source;
  };
  readonly selectorChanged: boolean;
  readonly selectorDelta: LabelDelta;
  readonly retainedWorkloads: readonly RetainedWorkloadMatch[];
  readonly newlyMatchedWorkloads: readonly NewlyMatchedWorkload[];
  readonly evidenceLevel: 'static_tool';
};

export type HelmServiceSelectorBroadeningDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly beforeCompleteness: 'complete' | 'incomplete' | 'failed';
      readonly afterCompleteness: 'complete' | 'incomplete' | 'failed';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'effective-namespace-mismatch';
      readonly evidenceLevel: 'static_tool';
    };

export type HelmServiceSelectorBroadeningResult = {
  readonly status: 'complete' | 'inconclusive';
  readonly findings: readonly HelmServiceSelectorBroadeningFinding[];
  readonly diagnostics: readonly HelmServiceSelectorBroadeningDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
};

interface ParsedService {
  readonly effectiveKey: string;
  readonly namespace: string;
  readonly name: string;
  readonly source: Source;
  readonly type: HelmSelectorBroadeningServiceType;
  readonly selector: Readonly<Record<string, string>>;
  readonly selectorKeys: readonly string[];
}

interface ParsedWorkload {
  readonly effectiveKey: string;
  readonly namespace: string;
  readonly kind: WorkloadKind;
  readonly name: string;
  readonly source: Source;
  readonly templateLabels: Readonly<Record<string, string>>;
}

const LIMIT = 10_000;
const COMPARISONS_LIMIT = 100_000;
const WORKLOAD_KINDS = new Set<WorkloadKind>([
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'ReplicaSet',
]);
const SERVICE_TYPES = new Set<HelmSelectorBroadeningServiceType>([
  'ClusterIP',
  'NodePort',
  'LoadBalancer',
  'ExternalName',
]);
const COMPLETENESS_VALUES = new Set(['complete', 'incomplete', 'failed']);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const namespaceOf = (resource: Resource, effectiveNamespace: string) =>
  resource.namespace ?? effectiveNamespace;

const resourceKey = (source: Source) =>
  JSON.stringify([
    source.resource.apiVersion,
    source.resource.kind,
    source.resource.name,
    source.resource.namespace ?? null,
  ]);

const effectiveResourceKey = (resource: Resource, effectiveNamespace: string) =>
  JSON.stringify([
    resource.apiVersion,
    resource.kind,
    resource.name,
    namespaceOf(resource, effectiveNamespace),
  ]);

function readLabels(value: unknown): Readonly<Record<string, string>> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const entries = Object.entries(value);
  if (entries.length > LIMIT) throw new Error('invalid normalized input');
  const result: Record<string, string> = {};
  for (const [key, label] of entries) {
    if (!identifier(key) || typeof label !== 'string' || label.length > 256)
      throw new Error('invalid normalized input');
    result[key] = label;
  }
  return result;
}

function sourceValid(source: Source, kind: string, apiVersion: string): boolean {
  return Boolean(
    source &&
    pathValid(source.path) &&
    source.resource &&
    Number.isSafeInteger(source.resource.documentIndex) &&
    source.resource.documentIndex >= 0 &&
    source.resource.kind === kind &&
    source.resource.apiVersion === apiVersion &&
    identifier(source.resource.name) &&
    (source.resource.namespace === undefined || identifier(source.resource.namespace)),
  );
}

function collectSnapshot(snapshot: HelmSelectorBroadeningSnapshot): {
  readonly services: Map<string, ParsedService>;
  readonly workloads: Map<string, ParsedWorkload>;
  readonly workloadsByNamespace: Map<string, ParsedWorkload[]>;
} {
  if (
    !snapshot ||
    !COMPLETENESS_VALUES.has(snapshot.completeness) ||
    !identifier(snapshot.effectiveNamespace) ||
    !Array.isArray(snapshot.services) ||
    !Array.isArray(snapshot.workloads) ||
    snapshot.services.length > LIMIT ||
    snapshot.workloads.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const seenRawServices = new Set<string>();
  const services = new Map<string, ParsedService>();
  for (const service of snapshot.services) {
    if (!sourceValid(service, 'Service', 'v1')) throw new Error('invalid normalized input');
    if (service.type !== undefined && !SERVICE_TYPES.has(service.type))
      throw new Error('invalid normalized input');
    const rawId = resourceKey(service);
    const effectiveId = effectiveResourceKey(service.resource, snapshot.effectiveNamespace);
    if (seenRawServices.has(rawId) || services.has(effectiveId))
      throw new Error('invalid normalized input');
    seenRawServices.add(rawId);
    const selector = readLabels(service.selector);
    services.set(effectiveId, {
      effectiveKey: effectiveId,
      namespace: namespaceOf(service.resource, snapshot.effectiveNamespace),
      name: service.resource.name,
      source: { path: service.path, resource: service.resource },
      type: service.type ?? 'ClusterIP',
      selector,
      selectorKeys: Object.keys(selector).sort(compareStrings),
    });
  }

  const seenRawWorkloads = new Set<string>();
  const workloads = new Map<string, ParsedWorkload>();
  const workloadsByNamespace = new Map<string, ParsedWorkload[]>();
  for (const workload of snapshot.workloads) {
    if (
      !workload ||
      !pathValid(workload.path) ||
      !workload.resource ||
      !Number.isSafeInteger(workload.resource.documentIndex) ||
      workload.resource.documentIndex < 0 ||
      workload.resource.apiVersion !== 'apps/v1' ||
      !WORKLOAD_KINDS.has(workload.resource.kind as WorkloadKind) ||
      !identifier(workload.resource.name) ||
      (workload.resource.namespace !== undefined && !identifier(workload.resource.namespace))
    )
      throw new Error('invalid normalized input');
    const rawId = resourceKey(workload);
    const effectiveId = effectiveResourceKey(workload.resource, snapshot.effectiveNamespace);
    if (seenRawWorkloads.has(rawId) || workloads.has(effectiveId))
      throw new Error('invalid normalized input');
    seenRawWorkloads.add(rawId);
    const templateLabels = readLabels(workload.templateLabels);
    const namespace = namespaceOf(workload.resource, snapshot.effectiveNamespace);
    const parsed: ParsedWorkload = {
      effectiveKey: effectiveId,
      namespace,
      kind: workload.resource.kind as WorkloadKind,
      name: workload.resource.name,
      source: { path: workload.path, resource: workload.resource },
      templateLabels,
    };
    workloads.set(effectiveId, parsed);
    let bucket = workloadsByNamespace.get(namespace);
    if (!bucket) {
      bucket = [];
      workloadsByNamespace.set(namespace, bucket);
    }
    bucket.push(parsed);
  }

  return { services, workloads, workloadsByNamespace };
}

function computeDelta(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
): { readonly delta: LabelDelta; readonly hasChanges: boolean } {
  const removed: Record<string, string> = {};
  const added: Record<string, string> = {};
  const changed: Record<string, { before: string; after: string }> = {};
  let hasChanges = false;

  const keys = new Set<string>([...Object.keys(before), ...Object.keys(after)]);
  for (const key of [...keys].sort(compareStrings)) {
    const inBefore = Object.hasOwn(before, key);
    const inAfter = Object.hasOwn(after, key);
    if (inBefore && !inAfter) {
      removed[key] = before[key]!;
      hasChanges = true;
    } else if (!inBefore && inAfter) {
      added[key] = after[key]!;
      hasChanges = true;
    } else if (before[key] !== after[key]) {
      changed[key] = { before: before[key]!, after: after[key]! };
      hasChanges = true;
    }
  }

  return { delta: { removed, added, changed }, hasChanges };
}

function matchWorkloads(
  service: ParsedService,
  workloadsByNamespace: Map<string, ParsedWorkload[]>,
  counter: { comparisons: number },
): Map<string, ParsedWorkload> {
  const matches = new Map<string, ParsedWorkload>();
  if (service.type === 'ExternalName' || service.selectorKeys.length === 0) return matches;

  const candidates = workloadsByNamespace.get(service.namespace);
  if (!candidates) return matches;

  for (const workload of candidates) {
    counter.comparisons += 1;
    if (counter.comparisons > COMPARISONS_LIMIT) throw new Error('invalid normalized input');
    const isMatch = service.selectorKeys.every(
      (key) =>
        Object.hasOwn(workload.templateLabels, key) &&
        workload.templateLabels[key] === service.selector[key],
    );
    if (isMatch) matches.set(workload.effectiveKey, workload);
  }
  return matches;
}

/**
 * Compares normalized Service selectors and workload pod template labels across two renders to
 * detect Services that retain at least one prior match while starting to match additional templates.
 */
export function detectHelmServiceSelectorBroadening(input: {
  readonly before: HelmSelectorBroadeningSnapshot;
  readonly after: HelmSelectorBroadeningSnapshot;
}): HelmServiceSelectorBroadeningResult {
  if (!input?.before || !input?.after) throw new Error('invalid normalized input');

  const before = collectSnapshot(input.before);
  const after = collectSnapshot(input.after);

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          beforeCompleteness: input.before.completeness,
          afterCompleteness: input.after.completeness,
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  }

  if (input.before.effectiveNamespace !== input.after.effectiveNamespace) {
    return {
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'effective-namespace-mismatch', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  const counter = { comparisons: 0 };
  const findings: HelmServiceSelectorBroadeningFinding[] = [];

  for (const [serviceKey, afterService] of after.services) {
    const beforeService = before.services.get(serviceKey);
    if (!beforeService) continue;

    const beforeMatches = matchWorkloads(beforeService, before.workloadsByNamespace, counter);
    if (beforeMatches.size === 0) continue;

    const afterMatches = matchWorkloads(afterService, after.workloadsByNamespace, counter);
    if (afterMatches.size === 0) continue;

    const retainedWorkloads: RetainedWorkloadMatch[] = [];
    const newlyMatchedWorkloads: NewlyMatchedWorkload[] = [];

    for (const [workloadKey, afterWorkload] of afterMatches) {
      const priorMatch = beforeMatches.get(workloadKey);
      if (priorMatch) {
        const { delta, hasChanges } = computeDelta(
          priorMatch.templateLabels,
          afterWorkload.templateLabels,
        );
        retainedWorkloads.push({
          kind: afterWorkload.kind,
          name: afterWorkload.name,
          namespace: afterWorkload.namespace,
          beforeSource: priorMatch.source,
          afterSource: afterWorkload.source,
          labelsChanged: hasChanges,
          labelDelta: delta,
        });
      } else {
        const priorWorkload = before.workloads.get(workloadKey);
        if (priorWorkload) {
          const { delta, hasChanges } = computeDelta(
            priorWorkload.templateLabels,
            afterWorkload.templateLabels,
          );
          newlyMatchedWorkloads.push({
            kind: afterWorkload.kind,
            name: afterWorkload.name,
            namespace: afterWorkload.namespace,
            beforeSource: priorWorkload.source,
            afterSource: afterWorkload.source,
            isNewWorkload: false,
            labelsChanged: hasChanges,
            labelDelta: delta,
          });
        } else {
          newlyMatchedWorkloads.push({
            kind: afterWorkload.kind,
            name: afterWorkload.name,
            namespace: afterWorkload.namespace,
            afterSource: afterWorkload.source,
            isNewWorkload: true,
            labelsChanged: false,
          });
        }
      }
    }

    if (retainedWorkloads.length === 0 || newlyMatchedWorkloads.length === 0) continue;

    retainedWorkloads.sort((a, b) =>
      compareStrings(
        JSON.stringify([a.namespace, a.kind, a.name]),
        JSON.stringify([b.namespace, b.kind, b.name]),
      ),
    );
    newlyMatchedWorkloads.sort((a, b) =>
      compareStrings(
        JSON.stringify([a.namespace, a.kind, a.name]),
        JSON.stringify([b.namespace, b.kind, b.name]),
      ),
    );

    const { delta: selectorDelta, hasChanges: selectorChanged } = computeDelta(
      beforeService.selector,
      afterService.selector,
    );

    findings.push({
      code: 'service-selector-broadened',
      service: {
        name: afterService.name,
        namespace: afterService.namespace,
        beforeSource: beforeService.source,
        afterSource: afterService.source,
      },
      selectorChanged,
      selectorDelta,
      retainedWorkloads,
      newlyMatchedWorkloads,
      evidenceLevel: 'static_tool',
    });
  }

  findings.sort((a, b) =>
    compareStrings(
      JSON.stringify([a.service.namespace, a.service.name]),
      JSON.stringify([b.service.namespace, b.service.name]),
    ),
  );

  return {
    status: 'complete',
    findings,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}
