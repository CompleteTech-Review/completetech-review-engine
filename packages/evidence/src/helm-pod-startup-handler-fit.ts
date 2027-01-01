import { projectHelmRenderInventory } from './helm-render-inventory.js';

export const HELM_POD_STARTUP_HANDLER_FIT_LIMIT = 10_000;
export const HELM_POD_STARTUP_SCHEDULE_MODEL = 'explicit-periodic-timeout-bounded' as const;

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type ProjectedInventory = ReturnType<typeof projectHelmRenderInventory>;
type ProjectedResource = ProjectedInventory['resources'][number];

export type HelmPodStartupProbeTimingField =
  'initialDelaySeconds' | 'periodSeconds' | 'failureThreshold' | 'timeoutSeconds';

export type HelmPodStartupMalformedField =
  HelmPodStartupProbeTimingField | 'probe' | 'minStartupDurationSeconds';

export type HelmPodStartupSideStatus =
  | 'fits'
  | 'boundary-start'
  | 'boundary-completion'
  | 'overlap'
  | 'shortfall'
  | 'absent'
  | 'missing-requirement'
  | 'unresolved-default'
  | 'malformed';

export type HelmPodStartupComparison =
  | 'new-shortfall'
  | 'shortfall-persists'
  | 'resolved-shortfall'
  | 'fits'
  | 'inconclusive'
  | 'absent'
  | 'probe-added'
  | 'probe-removed';

export interface HelmPodStartupLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmPodStartupWorkloadIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmPodStartupObservationInput {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly container: string;
  readonly startupProbe?: unknown;
  readonly minStartupDurationSeconds?: unknown;
}

export interface HelmPodStartupRenderInput {
  readonly inventory: InventoryInput;
  readonly observations: readonly HelmPodStartupObservationInput[];
}

export interface HelmPodStartupSideObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly status: HelmPodStartupSideStatus;
  readonly initialDelaySeconds?: number;
  readonly periodSeconds?: number;
  readonly failureThreshold?: number;
  readonly timeoutSeconds?: number;
  readonly firstProbeStartSeconds?: string;
  readonly finalFailureStartSeconds?: string;
  readonly finalFailureCompletionSeconds?: string;
  readonly minStartupDurationSeconds?: string;
  readonly shortfallSeconds?: string;
  readonly missingDefaults?: readonly HelmPodStartupProbeTimingField[];
  readonly malformedFields?: readonly HelmPodStartupMalformedField[];
}

export interface HelmPodStartupContainerObservation {
  readonly workload: HelmPodStartupWorkloadIdentity;
  readonly container: string;
  readonly before: HelmPodStartupSideObservation;
  readonly after: HelmPodStartupSideObservation;
  readonly comparison: HelmPodStartupComparison;
  readonly modelOnly: true;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmPodStartupShortfallFinding {
  readonly code: 'startup-probe-window-shortfall';
  readonly workload: HelmPodStartupWorkloadIdentity;
  readonly container: string;
  readonly beforeSource: HelmPodStartupLocation;
  readonly afterSource: HelmPodStartupLocation;
  readonly beforeStatus: 'fits' | 'boundary-start' | 'boundary-completion';
  readonly beforeFinalFailureStartSeconds: string;
  readonly beforeFinalFailureCompletionSeconds: string;
  readonly afterFirstProbeStartSeconds: string;
  readonly afterFinalFailureStartSeconds: string;
  readonly afterFinalFailureCompletionSeconds: string;
  readonly minStartupDurationSeconds: string;
  readonly shortfallSeconds: string;
  readonly scheduleModel: typeof HELM_POD_STARTUP_SCHEDULE_MODEL;
  readonly modelOnly: true;
  readonly evidenceLevel: 'static_tool';
}

export type HelmPodStartupDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly side: 'before' | 'after';
      readonly completeness: 'incomplete' | 'failed';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'ambiguous-workload';
      readonly side: 'before' | 'after';
      readonly workload: HelmPodStartupWorkloadIdentity;
      readonly locations: readonly HelmPodStartupLocation[];
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmPodStartupHandlerFitResult {
  readonly status: 'complete' | 'inconclusive';
  readonly scheduleModel: typeof HELM_POD_STARTUP_SCHEDULE_MODEL;
  readonly observations: readonly HelmPodStartupContainerObservation[];
  readonly findings: readonly HelmPodStartupShortfallFinding[];
  readonly diagnostics: readonly HelmPodStartupDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

interface ParsedEntry {
  readonly containerKey: string;
  readonly workloadKey: string;
  readonly workload: HelmPodStartupWorkloadIdentity;
  readonly container: string;
  readonly observation: HelmPodStartupSideObservation;
}

const INVALID_INPUT = 'invalid normalized input';
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const docKey = (templatePath: string, documentIndex: number): string =>
  JSON.stringify([templatePath, documentIndex]);
const workloadIdentityKey = (
  resource: Pick<ProjectedResource, 'apiVersion' | 'kind' | 'name' | 'namespace'>,
): string =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.namespace ?? null, resource.name]);
const compareLocations = (a: HelmPodStartupLocation, b: HelmPodStartupLocation): number =>
  compareText(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;
const compareWorkloads = (
  a: HelmPodStartupWorkloadIdentity,
  b: HelmPodStartupWorkloadIdentity,
): number =>
  compareText(a.apiVersion, b.apiVersion) ||
  compareText(a.kind, b.kind) ||
  compareText(a.namespace ?? '', b.namespace ?? '') ||
  compareText(a.name, b.name);
const compareEntries = (
  a: Pick<ParsedEntry, 'workload' | 'container'>,
  b: Pick<ParsedEntry, 'workload' | 'container'>,
): number => compareWorkloads(a.workload, b.workload) || compareText(a.container, b.container);

const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

const isNonShortfallStatus = (
  status: HelmPodStartupSideStatus,
): status is 'fits' | 'boundary-start' | 'boundary-completion' =>
  status === 'fits' || status === 'boundary-start' || status === 'boundary-completion';

function evaluateSide(input: HelmPodStartupObservationInput): HelmPodStartupSideObservation {
  const { templatePath, documentIndex, startupProbe, minStartupDurationSeconds } = input;

  if (startupProbe === undefined) {
    if (
      minStartupDurationSeconds !== undefined &&
      !isPositiveSafeInteger(minStartupDurationSeconds)
    ) {
      return {
        templatePath,
        documentIndex,
        status: 'malformed',
        malformedFields: ['minStartupDurationSeconds'],
      };
    }
    return {
      templatePath,
      documentIndex,
      status: 'absent',
      ...(minStartupDurationSeconds === undefined
        ? {}
        : { minStartupDurationSeconds: BigInt(minStartupDurationSeconds).toString() }),
    };
  }

  const malformedFields: HelmPodStartupMalformedField[] = [];
  const missingDefaults: HelmPodStartupProbeTimingField[] = [];

  let minStartup: number | undefined;
  if (minStartupDurationSeconds !== undefined) {
    if (isPositiveSafeInteger(minStartupDurationSeconds)) {
      minStartup = minStartupDurationSeconds;
    } else {
      malformedFields.push('minStartupDurationSeconds');
    }
  }

  if (startupProbe === null || typeof startupProbe !== 'object' || Array.isArray(startupProbe)) {
    malformedFields.push('probe');
    malformedFields.sort(compareText);
    return {
      templatePath,
      documentIndex,
      status: 'malformed',
      ...(minStartup === undefined
        ? {}
        : { minStartupDurationSeconds: BigInt(minStartup).toString() }),
      malformedFields,
    };
  }

  const record = startupProbe as Record<string, unknown>;

  let initialDelaySeconds: number | undefined;
  if (record.initialDelaySeconds === undefined) {
    missingDefaults.push('initialDelaySeconds');
  } else if (isNonNegativeSafeInteger(record.initialDelaySeconds)) {
    initialDelaySeconds = record.initialDelaySeconds;
  } else {
    malformedFields.push('initialDelaySeconds');
  }

  let periodSeconds: number | undefined;
  if (record.periodSeconds === undefined) {
    missingDefaults.push('periodSeconds');
  } else if (isPositiveSafeInteger(record.periodSeconds)) {
    periodSeconds = record.periodSeconds;
  } else {
    malformedFields.push('periodSeconds');
  }

  let failureThreshold: number | undefined;
  if (record.failureThreshold === undefined) {
    missingDefaults.push('failureThreshold');
  } else if (isPositiveSafeInteger(record.failureThreshold)) {
    failureThreshold = record.failureThreshold;
  } else {
    malformedFields.push('failureThreshold');
  }

  let timeoutSeconds: number | undefined;
  if (record.timeoutSeconds === undefined) {
    missingDefaults.push('timeoutSeconds');
  } else if (isPositiveSafeInteger(record.timeoutSeconds)) {
    timeoutSeconds = record.timeoutSeconds;
  } else {
    malformedFields.push('timeoutSeconds');
  }

  missingDefaults.sort(compareText);
  malformedFields.sort(compareText);

  const base = {
    templatePath,
    documentIndex,
    ...(initialDelaySeconds === undefined ? {} : { initialDelaySeconds }),
    ...(periodSeconds === undefined ? {} : { periodSeconds }),
    ...(failureThreshold === undefined ? {} : { failureThreshold }),
    ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
    ...(minStartup === undefined
      ? {}
      : { minStartupDurationSeconds: BigInt(minStartup).toString() }),
  };

  if (malformedFields.length > 0) {
    return { ...base, status: 'malformed', malformedFields };
  }

  if (missingDefaults.length > 0) {
    return { ...base, status: 'unresolved-default', missingDefaults };
  }

  const d = BigInt(initialDelaySeconds!);
  const p = BigInt(periodSeconds!);
  const f = BigInt(failureThreshold!);
  const t = BigInt(timeoutSeconds!);
  const firstProbeStart = d;
  const finalFailureStart = d + (f - 1n) * p;
  const finalFailureCompletion = finalFailureStart + t;

  const timingBase = {
    ...base,
    firstProbeStartSeconds: firstProbeStart.toString(),
    finalFailureStartSeconds: finalFailureStart.toString(),
    finalFailureCompletionSeconds: finalFailureCompletion.toString(),
  };

  if (minStartup === undefined) {
    return { ...timingBase, status: 'missing-requirement' };
  }

  const m = BigInt(minStartup);
  if (finalFailureCompletion < m) {
    return {
      ...timingBase,
      status: 'shortfall',
      shortfallSeconds: (m - finalFailureCompletion).toString(),
    };
  }
  if (finalFailureCompletion === m) {
    return { ...timingBase, status: 'boundary-completion' };
  }
  if (finalFailureStart < m) {
    return { ...timingBase, status: 'overlap' };
  }
  if (finalFailureStart === m) {
    return { ...timingBase, status: 'boundary-start' };
  }
  return { ...timingBase, status: 'fits' };
}

function collectSide(render: HelmPodStartupRenderInput) {
  if (
    !render ||
    typeof render !== 'object' ||
    !Array.isArray(render.observations) ||
    render.observations.length > HELM_POD_STARTUP_HANDLER_FIT_LIMIT
  ) {
    fail();
  }

  const projection = projectHelmRenderInventory(render.inventory);
  const resourcesByDoc = new Map<string, ProjectedResource>();
  const workloadLocations = new Map<string, HelmPodStartupLocation[]>();
  const workloadRefs = new Map<string, HelmPodStartupWorkloadIdentity>();
  const duplicateWorkloads = new Set<string>();

  for (const resource of projection.resources) {
    const location: HelmPodStartupLocation = {
      templatePath: resource.source.templatePath,
      documentIndex: resource.source.documentIndex,
    };
    const dKey = docKey(location.templatePath, location.documentIndex);
    resourcesByDoc.set(dKey, resource);

    const wKey = workloadIdentityKey(resource);
    const locations = workloadLocations.get(wKey) ?? [];
    locations.push(location);
    workloadLocations.set(wKey, locations);
    workloadRefs.set(wKey, {
      apiVersion: resource.apiVersion,
      kind: resource.kind,
      name: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
    });
    if (locations.length > 1) {
      duplicateWorkloads.add(wKey);
    }
  }

  const seenDocContainers = new Set<string>();
  const entries = new Map<string, ParsedEntry>();

  for (const obs of render.observations) {
    if (
      !obs ||
      typeof obs !== 'object' ||
      !pathValid(obs.templatePath) ||
      !Number.isSafeInteger(obs.documentIndex) ||
      obs.documentIndex < 0 ||
      !identifier(obs.container)
    ) {
      fail();
    }

    const dKey = docKey(obs.templatePath, obs.documentIndex);
    const resource = resourcesByDoc.get(dKey);
    if (!resource) {
      throw new Error(INVALID_INPUT);
    }

    const dcKey = JSON.stringify([obs.templatePath, obs.documentIndex, obs.container]);
    if (seenDocContainers.has(dcKey)) {
      fail();
    }
    seenDocContainers.add(dcKey);

    const wKey = workloadIdentityKey(resource);
    if (duplicateWorkloads.has(wKey)) {
      continue;
    }

    const cKey = JSON.stringify([wKey, obs.container]);
    if (entries.has(cKey)) {
      fail();
    }

    entries.set(cKey, {
      containerKey: cKey,
      workloadKey: wKey,
      workload: workloadRefs.get(wKey)!,
      container: obs.container,
      observation: evaluateSide(obs),
    });
  }

  return {
    completeness: projection.completeness,
    entries,
    workloadLocations,
    workloadRefs,
    duplicateWorkloads,
  };
}

/**
 * Checks whether declared startup probe failure windows now expire strictly
 * before an explicit minimum startup duration supplied for the same container.
 * Uses only explicit probe timing fields under the documented periodic
 * timeout-bounded schedule model (`explicit-periodic-timeout-bounded`),
 * distinguishing final failure start from timeout completion.
 * Does not estimate real startup durations or invoke Helm.
 */
export function compareHelmPodStartupHandlerFit(input: {
  readonly before: HelmPodStartupRenderInput;
  readonly after: HelmPodStartupRenderInput;
}): HelmPodStartupHandlerFitResult {
  if (!input || !input.before || !input.after) {
    fail();
  }

  const before = collectSide(input.before);
  const after = collectSide(input.after);

  if (before.completeness !== 'complete' || after.completeness !== 'complete') {
    const diagnostics: HelmPodStartupDiagnostic[] = [];
    for (const [side, collected] of [
      ['before', before],
      ['after', after],
    ] as const) {
      if (collected.completeness !== 'complete') {
        diagnostics.push({
          code: 'render-unavailable',
          side,
          completeness: collected.completeness,
          evidenceLevel: 'static_tool',
        });
      }
    }
    return {
      status: 'inconclusive',
      scheduleModel: HELM_POD_STARTUP_SCHEDULE_MODEL,
      observations: [],
      findings: [],
      diagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  const diagnostics: HelmPodStartupDiagnostic[] = [];
  for (const [side, collected] of [
    ['before', before],
    ['after', after],
  ] as const) {
    for (const wKey of collected.duplicateWorkloads) {
      diagnostics.push({
        code: 'ambiguous-workload',
        side,
        workload: collected.workloadRefs.get(wKey)!,
        locations: [...(collected.workloadLocations.get(wKey) ?? [])].sort(compareLocations),
        evidenceLevel: 'static_tool',
      });
    }
  }

  const ambiguousWorkloads = new Set([...before.duplicateWorkloads, ...after.duplicateWorkloads]);
  const paired: { before: ParsedEntry; after: ParsedEntry }[] = [];
  for (const [cKey, beforeEntry] of before.entries) {
    if (ambiguousWorkloads.has(beforeEntry.workloadKey)) continue;
    const afterEntry = after.entries.get(cKey);
    if (afterEntry !== undefined && !ambiguousWorkloads.has(afterEntry.workloadKey)) {
      paired.push({ before: beforeEntry, after: afterEntry });
    }
  }
  paired.sort((a, b) => compareEntries(a.before, b.before));

  const observations: HelmPodStartupContainerObservation[] = [];
  const findings: HelmPodStartupShortfallFinding[] = [];

  for (const pair of paired) {
    const bStatus = pair.before.observation.status;
    const aStatus = pair.after.observation.status;

    let comparison: HelmPodStartupComparison;
    if (bStatus === 'absent' && aStatus === 'absent') {
      comparison = 'absent';
    } else if (bStatus === 'absent') {
      comparison = 'probe-added';
    } else if (aStatus === 'absent') {
      comparison = 'probe-removed';
    } else if (bStatus === 'shortfall' && aStatus === 'shortfall') {
      comparison = 'shortfall-persists';
    } else if (bStatus === 'shortfall' && isNonShortfallStatus(aStatus)) {
      comparison = 'resolved-shortfall';
    } else if (isNonShortfallStatus(bStatus) && isNonShortfallStatus(aStatus)) {
      comparison = 'fits';
    } else if (isNonShortfallStatus(bStatus) && aStatus === 'shortfall') {
      comparison = 'new-shortfall';
    } else {
      comparison = 'inconclusive';
    }

    observations.push({
      workload: pair.before.workload,
      container: pair.before.container,
      before: pair.before.observation,
      after: pair.after.observation,
      comparison,
      modelOnly: true,
      evidenceLevel: 'static_tool',
    });

    if (comparison === 'new-shortfall' && isNonShortfallStatus(bStatus)) {
      findings.push({
        code: 'startup-probe-window-shortfall',
        workload: pair.before.workload,
        container: pair.before.container,
        beforeSource: {
          templatePath: pair.before.observation.templatePath,
          documentIndex: pair.before.observation.documentIndex,
        },
        afterSource: {
          templatePath: pair.after.observation.templatePath,
          documentIndex: pair.after.observation.documentIndex,
        },
        beforeStatus: bStatus,
        beforeFinalFailureStartSeconds: pair.before.observation.finalFailureStartSeconds!,
        beforeFinalFailureCompletionSeconds: pair.before.observation.finalFailureCompletionSeconds!,
        afterFirstProbeStartSeconds: pair.after.observation.firstProbeStartSeconds!,
        afterFinalFailureStartSeconds: pair.after.observation.finalFailureStartSeconds!,
        afterFinalFailureCompletionSeconds: pair.after.observation.finalFailureCompletionSeconds!,
        minStartupDurationSeconds: pair.after.observation.minStartupDurationSeconds!,
        shortfallSeconds: pair.after.observation.shortfallSeconds!,
        scheduleModel: HELM_POD_STARTUP_SCHEDULE_MODEL,
        modelOnly: true,
        evidenceLevel: 'static_tool',
      });
    }
  }

  diagnostics.sort((a, b) => {
    const base = compareText(a.code, b.code) || compareText(a.side, b.side);
    if (base !== 0) return base;
    if (a.code === 'ambiguous-workload' && b.code === 'ambiguous-workload') {
      return compareWorkloads(a.workload, b.workload);
    }
    return 0;
  });

  return {
    status: 'complete',
    scheduleModel: HELM_POD_STARTUP_SCHEDULE_MODEL,
    observations,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
