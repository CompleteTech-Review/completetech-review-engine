export const HELM_POD_READINESS_GATES_LIMITS = {
  maxTemplates: 10_000,
  maxDocuments: 10_000,
  maxReadinessGatesPerWorkload: 1_000,
  maxProducers: 10_000,
  maxConditionTypesPerProducer: 1_000,
  maxFindings: 10_000,
  maxDiagnostics: 10_000,
} as const;

export type HelmPodReadinessGateRenderCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmPodReadinessGateInventoryCompleteness = 'complete' | 'incomplete' | 'unavailable';

export interface HelmPodReadinessGateLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmPodReadinessGateWorkloadRef {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmPodReadinessGateDocument {
  readonly documentIndex: number;
  readonly workload: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly selectorResolved?: boolean;
    readonly podTemplate: {
      readonly readinessGates?: readonly string[];
    };
  };
}

export interface HelmPodReadinessGateRender {
  readonly renderRevision: string;
  readonly completeness: HelmPodReadinessGateRenderCompleteness;
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmPodReadinessGateDocument[];
  }[];
}

export interface HelmPodReadinessGateProducer {
  readonly producerId: string;
  readonly renderRevision: string;
  readonly workload: HelmPodReadinessGateWorkloadRef;
  readonly conditionTypes: readonly string[];
  readonly selectorResolved?: boolean;
}

export interface HelmPodReadinessGateProducerInventory {
  readonly renderRevision: string;
  readonly completeness: HelmPodReadinessGateInventoryCompleteness;
  readonly producers: readonly HelmPodReadinessGateProducer[];
}

export type HelmPodReadinessGateFindingReason = 'producer-removed' | 'added-without-producer';

export interface HelmPodReadinessGateFinding {
  readonly code: 'newly-unmatched-readiness-gate';
  readonly reason: HelmPodReadinessGateFindingReason;
  readonly workload: HelmPodReadinessGateWorkloadRef;
  readonly conditionType: string;
  readonly beforeLocation?: HelmPodReadinessGateLocation;
  readonly afterLocation: HelmPodReadinessGateLocation;
  readonly message: string;
  readonly evidenceLevel: 'static_tool';
}

export type HelmPodReadinessGateDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly side: 'before' | 'after';
      readonly completeness: 'incomplete' | 'failed';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'producer-inventory-unavailable';
      readonly side: 'before' | 'after';
      readonly reason: 'missing' | 'incomplete' | 'unavailable';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'producer-inventory-revision-mismatch';
      readonly side: 'before' | 'after';
      readonly expectedRevision: string;
      readonly actualRevision: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'producer-revision-mismatch';
      readonly side: 'before' | 'after';
      readonly producerId: string;
      readonly workload: HelmPodReadinessGateWorkloadRef;
      readonly expectedRevision: string;
      readonly actualRevision: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-workload-selector';
      readonly side: 'before' | 'after';
      readonly workload: HelmPodReadinessGateWorkloadRef;
      readonly location?: HelmPodReadinessGateLocation;
      readonly producerId?: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'ambiguous-workload';
      readonly side: 'before' | 'after';
      readonly workload: HelmPodReadinessGateWorkloadRef;
      readonly locations: readonly HelmPodReadinessGateLocation[];
      readonly evidenceLevel: 'static_tool';
    };

export type HelmPodReadinessGateComparisonResult =
  | {
      readonly status: 'complete';
      readonly findings: readonly HelmPodReadinessGateFinding[];
      readonly diagnostics: readonly HelmPodReadinessGateDiagnostic[];
      readonly evidenceCeiling: 'static_tool';
    }
  | {
      readonly status: 'inconclusive';
      readonly findings: readonly [];
      readonly diagnostics: readonly HelmPodReadinessGateDiagnostic[];
      readonly evidenceCeiling: 'static_tool';
    };

const INVALID_INPUT = 'invalid normalized input';
const RESOURCE_LIMIT = 'resource limit';

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareLocations = (
  a: HelmPodReadinessGateLocation,
  b: HelmPodReadinessGateLocation,
): number => compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const workloadKeyOf = (workload: HelmPodReadinessGateWorkloadRef): string =>
  JSON.stringify([workload.namespace ?? null, workload.kind, workload.name]);

const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

const limitFail = (): never => {
  throw new Error(RESOURCE_LIMIT);
};

function pushDiagnostic(
  diagnostics: HelmPodReadinessGateDiagnostic[],
  diagnostic: HelmPodReadinessGateDiagnostic,
): void {
  if (diagnostics.length >= HELM_POD_READINESS_GATES_LIMITS.maxDiagnostics) limitFail();
  diagnostics.push(diagnostic);
}

function pushFinding(
  findings: HelmPodReadinessGateFinding[],
  finding: HelmPodReadinessGateFinding,
): void {
  if (findings.length >= HELM_POD_READINESS_GATES_LIMITS.maxFindings) limitFail();
  findings.push(finding);
}

function diagnosticSortKey(item: HelmPodReadinessGateDiagnostic): string {
  const workload = 'workload' in item ? item.workload : undefined;
  return JSON.stringify([
    item.code,
    item.side,
    workload?.namespace ?? '',
    workload?.kind ?? '',
    workload?.name ?? '',
    'producerId' in item ? (item.producerId ?? '') : '',
    'location' in item && item.location ? item.location.templatePath : '',
    'location' in item && item.location ? item.location.documentIndex : -1,
  ]);
}

function findingSortKey(item: HelmPodReadinessGateFinding): string {
  return JSON.stringify([
    item.workload.namespace ?? '',
    item.workload.kind,
    item.workload.name,
    item.conditionType,
    item.afterLocation.templatePath,
    item.afterLocation.documentIndex,
  ]);
}

interface WorkloadEntry {
  readonly workload: HelmPodReadinessGateWorkloadRef;
  readonly location: HelmPodReadinessGateLocation;
  readonly readinessGates: ReadonlySet<string>;
}

interface UnresolvedWorkloadSelector {
  readonly workload: HelmPodReadinessGateWorkloadRef;
  readonly location: HelmPodReadinessGateLocation;
}

function collectRender(render: HelmPodReadinessGateRender) {
  if (
    !render ||
    typeof render !== 'object' ||
    !identifier(render.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > HELM_POD_READINESS_GATES_LIMITS.maxTemplates
  ) {
    fail();
  }

  let documentCount = 0;
  const seenTemplatePaths = new Set<string>();
  const documentKeys = new Set<string>();
  const workloads = new Map<string, WorkloadEntry>();
  const workloadLocations = new Map<string, HelmPodReadinessGateLocation[]>();
  const workloadRefs = new Map<string, HelmPodReadinessGateWorkloadRef>();
  const duplicateWorkloads = new Set<string>();
  const unresolvedSelectors: UnresolvedWorkloadSelector[] = [];

  for (const template of render.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      seenTemplatePaths.has(template.path) ||
      !Array.isArray(template.documents)
    ) {
      fail();
    }
    seenTemplatePaths.add(template.path);
    documentCount += template.documents.length;
    if (documentCount > HELM_POD_READINESS_GATES_LIMITS.maxDocuments) fail();

    for (const document of template.documents) {
      const workload = document?.workload;
      const podTemplate = workload?.podTemplate;
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !workload ||
        typeof workload !== 'object' ||
        !identifier(workload.kind) ||
        !identifier(workload.name) ||
        (workload.namespace !== undefined && !identifier(workload.namespace)) ||
        (workload.selectorResolved !== undefined &&
          typeof workload.selectorResolved !== 'boolean') ||
        !podTemplate ||
        typeof podTemplate !== 'object' ||
        Array.isArray(podTemplate)
      ) {
        fail();
      }

      const rawGates = podTemplate.readinessGates;
      if (
        rawGates !== undefined &&
        (!Array.isArray(rawGates) ||
          rawGates.length > HELM_POD_READINESS_GATES_LIMITS.maxReadinessGatesPerWorkload ||
          rawGates.some((gate) => !identifier(gate)))
      ) {
        fail();
      }

      const documentKey = JSON.stringify([template.path, document.documentIndex]);
      if (documentKeys.has(documentKey)) fail();
      documentKeys.add(documentKey);

      const workloadRef: HelmPodReadinessGateWorkloadRef = {
        kind: workload.kind,
        name: workload.name,
        ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
      };
      const workloadKey = workloadKeyOf(workloadRef);
      const location: HelmPodReadinessGateLocation = {
        templatePath: template.path,
        documentIndex: document.documentIndex,
      };

      if (workload.selectorResolved === false) {
        unresolvedSelectors.push({ workload: workloadRef, location });
      }

      const locations = workloadLocations.get(workloadKey) ?? [];
      locations.push(location);
      workloadLocations.set(workloadKey, locations);
      workloadRefs.set(workloadKey, workloadRef);
      if (locations.length > 1) {
        duplicateWorkloads.add(workloadKey);
        continue;
      }

      workloads.set(workloadKey, {
        workload: workloadRef,
        location,
        readinessGates: new Set(rawGates ?? []),
      });
    }
  }

  return { workloads, workloadLocations, workloadRefs, duplicateWorkloads, unresolvedSelectors };
}

interface ProducerRevisionMismatch {
  readonly producerId: string;
  readonly workload: HelmPodReadinessGateWorkloadRef;
  readonly expectedRevision: string;
  readonly actualRevision: string;
}

interface UnresolvedProducerSelector {
  readonly producerId: string;
  readonly workload: HelmPodReadinessGateWorkloadRef;
}

function collectProducers(
  expectedRevision: string,
  inventory: HelmPodReadinessGateProducerInventory | undefined,
) {
  if (inventory === undefined) {
    return {
      available: false as const,
      reason: 'missing' as const,
    };
  }

  if (
    !inventory ||
    typeof inventory !== 'object' ||
    !identifier(inventory.renderRevision) ||
    !['complete', 'incomplete', 'unavailable'].includes(inventory.completeness) ||
    !Array.isArray(inventory.producers) ||
    inventory.producers.length > HELM_POD_READINESS_GATES_LIMITS.maxProducers
  ) {
    fail();
  }

  const byWorkload = new Map<string, Set<string>>();
  const revisionMismatches: ProducerRevisionMismatch[] = [];
  const unresolvedSelectors: UnresolvedProducerSelector[] = [];

  for (const entry of inventory.producers) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !identifier(entry.producerId) ||
      !identifier(entry.renderRevision) ||
      !entry.workload ||
      typeof entry.workload !== 'object' ||
      !identifier(entry.workload.kind) ||
      !identifier(entry.workload.name) ||
      (entry.workload.namespace !== undefined && !identifier(entry.workload.namespace)) ||
      (entry.selectorResolved !== undefined && typeof entry.selectorResolved !== 'boolean') ||
      !Array.isArray(entry.conditionTypes) ||
      entry.conditionTypes.length > HELM_POD_READINESS_GATES_LIMITS.maxConditionTypesPerProducer ||
      entry.conditionTypes.some((conditionType) => !identifier(conditionType))
    ) {
      fail();
    }

    const workloadRef: HelmPodReadinessGateWorkloadRef = {
      kind: entry.workload.kind,
      name: entry.workload.name,
      ...(entry.workload.namespace === undefined ? {} : { namespace: entry.workload.namespace }),
    };

    if (entry.renderRevision !== expectedRevision) {
      revisionMismatches.push({
        producerId: entry.producerId,
        workload: workloadRef,
        expectedRevision,
        actualRevision: entry.renderRevision,
      });
    }

    if (entry.selectorResolved === false) {
      unresolvedSelectors.push({
        producerId: entry.producerId,
        workload: workloadRef,
      });
    }

    const workloadKey = workloadKeyOf(workloadRef);
    const conditions = byWorkload.get(workloadKey) ?? new Set<string>();
    for (const conditionType of entry.conditionTypes) {
      conditions.add(conditionType);
    }
    byWorkload.set(workloadKey, conditions);
  }

  if (inventory.completeness !== 'complete') {
    return {
      available: false as const,
      reason: inventory.completeness,
    };
  }

  return {
    available: true as const,
    renderRevision: inventory.renderRevision,
    byWorkload,
    revisionMismatches,
    unresolvedSelectors,
  };
}

/**
 * Compares normalized rendered workload templates for newly unmatched readiness gate
 * condition types against complete caller-provided producer inventories bound to each
 * workload identity and render revision.
 *
 * Strictly offline and internal: inspects only declared associations and never asserts
 * whether pods actually become ready in a cluster.
 */
export function compareHelmPodReadinessGates(input: {
  readonly before: HelmPodReadinessGateRender;
  readonly after: HelmPodReadinessGateRender;
  readonly beforeProducers?: HelmPodReadinessGateProducerInventory;
  readonly afterProducers?: HelmPodReadinessGateProducerInventory;
}): HelmPodReadinessGateComparisonResult {
  if (!input || !input.before || !input.after) fail();

  const before = collectRender(input.before);
  const after = collectRender(input.after);
  const beforeProducers = collectProducers(input.before.renderRevision, input.beforeProducers);
  const afterProducers = collectProducers(input.after.renderRevision, input.afterProducers);

  const inconclusiveDiagnostics: HelmPodReadinessGateDiagnostic[] = [];

  for (const [side, render] of [
    ['before', input.before],
    ['after', input.after],
  ] as const) {
    if (render.completeness !== 'complete') {
      pushDiagnostic(inconclusiveDiagnostics, {
        code: 'render-unavailable',
        side,
        completeness: render.completeness,
        evidenceLevel: 'static_tool',
      });
    }
  }

  for (const [side, render, producers] of [
    ['before', input.before, beforeProducers],
    ['after', input.after, afterProducers],
  ] as const) {
    if (!producers.available) {
      pushDiagnostic(inconclusiveDiagnostics, {
        code: 'producer-inventory-unavailable',
        side,
        reason: producers.reason,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    if (producers.renderRevision !== render.renderRevision) {
      pushDiagnostic(inconclusiveDiagnostics, {
        code: 'producer-inventory-revision-mismatch',
        side,
        expectedRevision: render.renderRevision,
        actualRevision: producers.renderRevision,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    for (const mismatch of producers.revisionMismatches) {
      pushDiagnostic(inconclusiveDiagnostics, {
        code: 'producer-revision-mismatch',
        side,
        producerId: mismatch.producerId,
        workload: mismatch.workload,
        expectedRevision: mismatch.expectedRevision,
        actualRevision: mismatch.actualRevision,
        evidenceLevel: 'static_tool',
      });
    }

    for (const unresolved of producers.unresolvedSelectors) {
      pushDiagnostic(inconclusiveDiagnostics, {
        code: 'unresolved-workload-selector',
        side,
        workload: unresolved.workload,
        producerId: unresolved.producerId,
        evidenceLevel: 'static_tool',
      });
    }
  }

  for (const [side, renderData] of [
    ['before', before],
    ['after', after],
  ] as const) {
    for (const unresolved of renderData.unresolvedSelectors) {
      pushDiagnostic(inconclusiveDiagnostics, {
        code: 'unresolved-workload-selector',
        side,
        workload: unresolved.workload,
        location: unresolved.location,
        evidenceLevel: 'static_tool',
      });
    }
  }

  if (inconclusiveDiagnostics.length > 0) {
    inconclusiveDiagnostics.sort((a, b) =>
      compareStrings(diagnosticSortKey(a), diagnosticSortKey(b)),
    );
    return {
      status: 'inconclusive',
      findings: [],
      diagnostics: inconclusiveDiagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  const diagnostics: HelmPodReadinessGateDiagnostic[] = [];
  for (const [side, renderData] of [
    ['before', before],
    ['after', after],
  ] as const) {
    for (const workloadKey of renderData.duplicateWorkloads) {
      const workload = renderData.workloadRefs.get(workloadKey)!;
      const locations = [...(renderData.workloadLocations.get(workloadKey) ?? [])].sort(
        compareLocations,
      );
      pushDiagnostic(diagnostics, {
        code: 'ambiguous-workload',
        side,
        workload,
        locations,
        evidenceLevel: 'static_tool',
      });
    }
  }

  const ambiguousWorkloads = new Set([...before.duplicateWorkloads, ...after.duplicateWorkloads]);
  const beforeProducedMap = beforeProducers.available ? beforeProducers.byWorkload : new Map();
  const afterProducedMap = afterProducers.available ? afterProducers.byWorkload : new Map();
  const findings: HelmPodReadinessGateFinding[] = [];

  for (const [workloadKey, prior] of before.workloads) {
    const current = after.workloads.get(workloadKey);
    if (!current || ambiguousWorkloads.has(workloadKey)) continue;

    const priorProduced = beforeProducedMap.get(workloadKey) ?? new Set<string>();
    const currentProduced = afterProducedMap.get(workloadKey) ?? new Set<string>();

    for (const conditionType of current.readinessGates) {
      if (currentProduced.has(conditionType)) continue;

      const wasDeclaredBefore = prior.readinessGates.has(conditionType);
      const wasMatchedBefore = wasDeclaredBefore && priorProduced.has(conditionType);

      if (!wasDeclaredBefore) {
        pushFinding(findings, {
          code: 'newly-unmatched-readiness-gate',
          reason: 'added-without-producer',
          workload: current.workload,
          conditionType,
          afterLocation: current.location,
          message:
            'Workload pod template declares a readiness gate condition type without a matching declared producer in the provided inventory; this analysis does not assert whether pods actually become ready.',
          evidenceLevel: 'static_tool',
        });
      } else if (wasMatchedBefore) {
        pushFinding(findings, {
          code: 'newly-unmatched-readiness-gate',
          reason: 'producer-removed',
          workload: current.workload,
          conditionType,
          beforeLocation: prior.location,
          afterLocation: current.location,
          message:
            'Workload pod template declares a readiness gate condition type whose previously matching declared producer is absent from the after inventory; this analysis does not assert whether pods actually become ready.',
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  findings.sort((a, b) => compareStrings(findingSortKey(a), findingSortKey(b)));
  diagnostics.sort((a, b) => compareStrings(diagnosticSortKey(a), diagnosticSortKey(b)));

  return {
    status: 'complete',
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
