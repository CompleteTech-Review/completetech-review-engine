import { projectHelmRenderInventory } from './helm-render-inventory.js';

type RenderInput = Parameters<typeof projectHelmRenderInventory>[0];
type Projection = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Projection['resources'][number];
type Revision = 'before' | 'after';

export const HELM_CRONJOB_NAME_LIMIT = 52;
export const HELM_CRONJOB_NAME_BUDGET_LIMIT = 10_000;

const SUPPORTED_CRONJOB_API_VERSION = 'batch/v1' as const;
const EVIDENCE_LEVEL = 'static_tool' as const;
const INVALID_INPUT = 'invalid normalized input';

export type HelmCronJobNameEvidenceLevel = typeof EVIDENCE_LEVEL;

export interface HelmCronJobIdentity {
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmCronJobRename {
  readonly from: HelmCronJobIdentity;
  readonly to: HelmCronJobIdentity;
}

export interface HelmCronJobNameLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmCronJobNameSide {
  readonly apiVersion: typeof SUPPORTED_CRONJOB_API_VERSION;
  readonly kind: 'CronJob';
  readonly name: string;
  readonly nameLength: number;
  readonly namespace?: string;
  readonly source: HelmCronJobNameLocation;
}

export type HelmCronJobNameFindingReason = 'cronjob-added' | 'renamed-over-limit';

export interface HelmCronJobNameFinding {
  readonly code: 'cronjob-name-exceeds-limit';
  readonly reason: HelmCronJobNameFindingReason;
  readonly apiVersion: typeof SUPPORTED_CRONJOB_API_VERSION;
  readonly kind: 'CronJob';
  readonly name: string;
  readonly namespace?: string;
  readonly nameLength: number;
  readonly limit: typeof HELM_CRONJOB_NAME_LIMIT;
  readonly overage: number;
  readonly before: HelmCronJobNameSide | null;
  readonly after: HelmCronJobNameSide;
  readonly evidenceLevel: HelmCronJobNameEvidenceLevel;
}

export type HelmCronJobPreExistingReason = 'unchanged-over-limit' | 'renamed-still-over-limit';

export interface HelmCronJobPreExistingName {
  readonly code: 'cronjob-name-previously-exceeds-limit';
  readonly reason: HelmCronJobPreExistingReason;
  readonly apiVersion: typeof SUPPORTED_CRONJOB_API_VERSION;
  readonly kind: 'CronJob';
  readonly name: string;
  readonly namespace?: string;
  readonly nameLength: number;
  readonly limit: typeof HELM_CRONJOB_NAME_LIMIT;
  readonly overage: number;
  readonly before: HelmCronJobNameSide;
  readonly after: HelmCronJobNameSide;
  readonly evidenceLevel: HelmCronJobNameEvidenceLevel;
}

export interface HelmCronJobNameDuplicate {
  readonly revision: Revision;
  readonly apiVersion: typeof SUPPORTED_CRONJOB_API_VERSION;
  readonly kind: 'CronJob';
  readonly name: string;
  readonly namespace?: string;
  readonly locations: readonly HelmCronJobNameLocation[];
  readonly evidenceLevel: HelmCronJobNameEvidenceLevel;
}

export type HelmCronJobNameDiagnosticCode =
  'render-unavailable' | 'unsupported-cronjob-version' | 'unresolved-rename';

export interface HelmCronJobNameDiagnostic {
  readonly code: HelmCronJobNameDiagnosticCode;
  readonly revision?: Revision;
  readonly completeness?: 'missing' | 'incomplete' | 'failed';
  readonly apiVersion?: string;
  readonly kind?: string;
  readonly name?: string;
  readonly namespace?: string;
  readonly source?: HelmCronJobNameLocation;
  readonly from?: HelmCronJobIdentity;
  readonly to?: HelmCronJobIdentity;
  readonly message: string;
  readonly evidenceLevel: HelmCronJobNameEvidenceLevel;
}

export interface HelmCronJobChartRef {
  readonly name: string;
  readonly version: string;
  readonly renderRevision: string;
}

export interface HelmCronJobNameBudgetResult {
  readonly schemaVersion: 'helm-cronjob-name-budget/v1';
  readonly status: 'complete' | 'inconclusive';
  readonly limit: typeof HELM_CRONJOB_NAME_LIMIT;
  readonly beforeChart: HelmCronJobChartRef | null;
  readonly afterChart: HelmCronJobChartRef | null;
  readonly findings: readonly HelmCronJobNameFinding[];
  readonly preExisting: readonly HelmCronJobPreExistingName[];
  readonly duplicates: readonly HelmCronJobNameDuplicate[];
  readonly diagnostics: readonly HelmCronJobNameDiagnostic[];
  readonly validationDiagnostics: {
    readonly before: Projection['diagnostics'];
    readonly after: Projection['diagnostics'];
  };
  readonly evidenceCeiling: HelmCronJobNameEvidenceLevel;
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const identityKey = (value: { readonly name: string; readonly namespace?: string }): string =>
  JSON.stringify([value.namespace ?? null, value.name]);
const compareLocations = (a: HelmCronJobNameLocation, b: HelmCronJobNameLocation): number =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;
const compareByIdentity = (
  a: { readonly namespace?: string; readonly name: string },
  b: { readonly namespace?: string; readonly name: string },
): number => compareStrings(a.namespace ?? '', b.namespace ?? '') || compareStrings(a.name, b.name);

const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

function identityFields(value: HelmCronJobIdentity): HelmCronJobIdentity {
  return {
    name: value.name,
    ...(value.namespace === undefined ? {} : { namespace: value.namespace }),
  };
}

function resourceLocation(resource: Resource): HelmCronJobNameLocation {
  return {
    templatePath: resource.source.templatePath,
    documentIndex: resource.source.documentIndex,
  };
}

function toSide(resource: Resource): HelmCronJobNameSide {
  return {
    apiVersion: SUPPORTED_CRONJOB_API_VERSION,
    kind: 'CronJob',
    name: resource.name,
    nameLength: resource.name.length,
    ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
    source: resourceLocation(resource),
  };
}

function toChartRef(projection: Projection): HelmCronJobChartRef {
  return {
    name: projection.chart.name,
    version: projection.chart.version,
    renderRevision: projection.renderRevision,
  };
}

function normalizeRenames(renames: readonly HelmCronJobRename[] | undefined): HelmCronJobRename[] {
  if (renames === undefined) return [];
  if (!Array.isArray(renames) || renames.length > HELM_CRONJOB_NAME_BUDGET_LIMIT) fail();
  const seenFrom = new Set<string>();
  const seenTo = new Set<string>();
  const normalized: HelmCronJobRename[] = [];
  for (const entry of renames) {
    if (
      !entry ||
      !entry.from ||
      !entry.to ||
      !identifier(entry.from.name) ||
      (entry.from.namespace !== undefined && !identifier(entry.from.namespace)) ||
      !identifier(entry.to.name) ||
      (entry.to.namespace !== undefined && !identifier(entry.to.namespace))
    )
      fail();
    const fromKey = identityKey(entry.from);
    const toKey = identityKey(entry.to);
    if (fromKey === toKey || seenFrom.has(fromKey) || seenTo.has(toKey)) fail();
    seenFrom.add(fromKey);
    seenTo.add(toKey);
    normalized.push({
      from: identityFields(entry.from),
      to: identityFields(entry.to),
    });
  }
  return normalized;
}

function groupSupportedCronJobs(
  revision: Revision,
  resources: readonly Resource[],
  diagnostics: HelmCronJobNameDiagnostic[],
): Map<string, Resource[]> {
  const groups = new Map<string, Resource[]>();
  for (const resource of resources) {
    if (resource.kind !== 'CronJob') continue;
    if (resource.apiVersion !== SUPPORTED_CRONJOB_API_VERSION) {
      diagnostics.push({
        code: 'unsupported-cronjob-version',
        revision,
        apiVersion: resource.apiVersion,
        kind: resource.kind,
        name: resource.name,
        ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
        source: resourceLocation(resource),
        message: `CronJob "${resource.name}" uses unsupported apiVersion "${resource.apiVersion}"; only ${SUPPORTED_CRONJOB_API_VERSION} is checked.`,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }
    const id = identityKey(resource);
    const group = groups.get(id) ?? [];
    group.push(resource);
    groups.set(id, group);
  }
  return groups;
}

function duplicateRows(
  revision: Revision,
  groups: Map<string, Resource[]>,
): HelmCronJobNameDuplicate[] {
  return [...groups]
    .filter(([, resources]) => resources.length > 1)
    .map(([, resources]) => {
      const first = resources[0]!;
      return {
        revision,
        apiVersion: SUPPORTED_CRONJOB_API_VERSION,
        kind: 'CronJob' as const,
        name: first.name,
        ...(first.namespace === undefined ? {} : { namespace: first.namespace }),
        locations: resources.map(resourceLocation).sort(compareLocations),
        evidenceLevel: EVIDENCE_LEVEL,
      };
    })
    .sort(compareByIdentity);
}

/**
 * Checks normalized complete Helm renders for batch/v1 CronJob names exceeding
 * the Kubernetes 52-character controller limit. Preserves source references
 * and namespace identity, distinguishes newly invalid names (including
 * caller-identified renames) from previously invalid ones, and keeps this
 * controller-specific check separate from general object name validation.
 * Evidence is capped at static_tool.
 */
export function compareHelmCronJobNameBudget(input: {
  readonly before?: RenderInput;
  readonly after?: RenderInput;
  readonly renames?: readonly HelmCronJobRename[];
}): HelmCronJobNameBudgetResult {
  if (!input) fail();
  const renames = normalizeRenames(input.renames);

  const before = input.before === undefined ? undefined : projectHelmRenderInventory(input.before);
  const after = input.after === undefined ? undefined : projectHelmRenderInventory(input.after);
  if (before && after && before.chart.name !== after.chart.name) fail();

  const beforeChart = before ? toChartRef(before) : null;
  const afterChart = after ? toChartRef(after) : null;
  const validationDiagnostics = {
    before: before ? before.diagnostics : [],
    after: after ? after.diagnostics : [],
  };

  if (
    !before ||
    !after ||
    before.completeness !== 'complete' ||
    after.completeness !== 'complete'
  ) {
    const diagnostics: HelmCronJobNameDiagnostic[] = [];
    if (!before || before.completeness !== 'complete') {
      const completeness: 'missing' | 'incomplete' | 'failed' = !before
        ? 'missing'
        : before.completeness === 'failed'
          ? 'failed'
          : 'incomplete';
      diagnostics.push({
        code: 'render-unavailable',
        revision: 'before',
        completeness,
        message: `Before render evidence is ${completeness}; comparison is inconclusive.`,
        evidenceLevel: EVIDENCE_LEVEL,
      });
    }
    if (!after || after.completeness !== 'complete') {
      const completeness: 'missing' | 'incomplete' | 'failed' = !after
        ? 'missing'
        : after.completeness === 'failed'
          ? 'failed'
          : 'incomplete';
      diagnostics.push({
        code: 'render-unavailable',
        revision: 'after',
        completeness,
        message: `After render evidence is ${completeness}; comparison is inconclusive.`,
        evidenceLevel: EVIDENCE_LEVEL,
      });
    }
    return {
      schemaVersion: 'helm-cronjob-name-budget/v1',
      status: 'inconclusive',
      limit: HELM_CRONJOB_NAME_LIMIT,
      beforeChart,
      afterChart,
      findings: [],
      preExisting: [],
      duplicates: [],
      diagnostics,
      validationDiagnostics,
      evidenceCeiling: EVIDENCE_LEVEL,
    };
  }

  const diagnostics: HelmCronJobNameDiagnostic[] = [];
  const beforeGroups = groupSupportedCronJobs('before', before.resources, diagnostics);
  const afterGroups = groupSupportedCronJobs('after', after.resources, diagnostics);
  const duplicates = [
    ...duplicateRows('before', beforeGroups),
    ...duplicateRows('after', afterGroups),
  ];

  const findings: HelmCronJobNameFinding[] = [];
  const preExisting: HelmCronJobPreExistingName[] = [];
  const matchedBefore = new Set<string>();
  const matchedAfter = new Set<string>();

  for (const rename of renames) {
    const fromKey = identityKey(rename.from);
    const toKey = identityKey(rename.to);
    const prior = beforeGroups.get(fromKey);
    const current = afterGroups.get(toKey);
    if (!prior || prior.length !== 1 || !current || current.length !== 1) {
      diagnostics.push({
        code: 'unresolved-rename',
        from: rename.from,
        to: rename.to,
        message: `Caller-identified rename from "${rename.from.name}" to "${rename.to.name}" could not be resolved uniquely in both renders.`,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    const previousResource = prior[0]!;
    const currentResource = current[0]!;
    matchedBefore.add(fromKey);
    matchedAfter.add(toKey);

    if (currentResource.name.length <= HELM_CRONJOB_NAME_LIMIT) continue;

    const beforeSide = toSide(previousResource);
    const afterSide = toSide(currentResource);
    const overage = currentResource.name.length - HELM_CRONJOB_NAME_LIMIT;

    if (previousResource.name.length > HELM_CRONJOB_NAME_LIMIT) {
      preExisting.push({
        code: 'cronjob-name-previously-exceeds-limit',
        reason: 'renamed-still-over-limit',
        apiVersion: SUPPORTED_CRONJOB_API_VERSION,
        kind: 'CronJob',
        name: currentResource.name,
        ...(currentResource.namespace === undefined
          ? {}
          : { namespace: currentResource.namespace }),
        nameLength: currentResource.name.length,
        limit: HELM_CRONJOB_NAME_LIMIT,
        overage,
        before: beforeSide,
        after: afterSide,
        evidenceLevel: EVIDENCE_LEVEL,
      });
    } else {
      findings.push({
        code: 'cronjob-name-exceeds-limit',
        reason: 'renamed-over-limit',
        apiVersion: SUPPORTED_CRONJOB_API_VERSION,
        kind: 'CronJob',
        name: currentResource.name,
        ...(currentResource.namespace === undefined
          ? {}
          : { namespace: currentResource.namespace }),
        nameLength: currentResource.name.length,
        limit: HELM_CRONJOB_NAME_LIMIT,
        overage,
        before: beforeSide,
        after: afterSide,
        evidenceLevel: EVIDENCE_LEVEL,
      });
    }
  }

  for (const [id, current] of afterGroups) {
    if (matchedAfter.has(id) || current.length !== 1) continue;
    const currentResource = current[0]!;
    if (currentResource.name.length <= HELM_CRONJOB_NAME_LIMIT) continue;

    const afterSide = toSide(currentResource);
    const overage = currentResource.name.length - HELM_CRONJOB_NAME_LIMIT;
    const prior = beforeGroups.get(id);

    if (prior && prior.length === 1 && !matchedBefore.has(id)) {
      preExisting.push({
        code: 'cronjob-name-previously-exceeds-limit',
        reason: 'unchanged-over-limit',
        apiVersion: SUPPORTED_CRONJOB_API_VERSION,
        kind: 'CronJob',
        name: currentResource.name,
        ...(currentResource.namespace === undefined
          ? {}
          : { namespace: currentResource.namespace }),
        nameLength: currentResource.name.length,
        limit: HELM_CRONJOB_NAME_LIMIT,
        overage,
        before: toSide(prior[0]!),
        after: afterSide,
        evidenceLevel: EVIDENCE_LEVEL,
      });
      continue;
    }

    if (prior && prior.length > 1) continue;

    findings.push({
      code: 'cronjob-name-exceeds-limit',
      reason: 'cronjob-added',
      apiVersion: SUPPORTED_CRONJOB_API_VERSION,
      kind: 'CronJob',
      name: currentResource.name,
      ...(currentResource.namespace === undefined ? {} : { namespace: currentResource.namespace }),
      nameLength: currentResource.name.length,
      limit: HELM_CRONJOB_NAME_LIMIT,
      overage,
      before: null,
      after: afterSide,
      evidenceLevel: EVIDENCE_LEVEL,
    });
  }

  findings.sort(compareByIdentity);
  preExisting.sort(compareByIdentity);
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.code, b.code) ||
      compareStrings(a.revision ?? '', b.revision ?? '') ||
      compareStrings(a.namespace ?? '', b.namespace ?? '') ||
      compareStrings(a.name ?? '', b.name ?? '') ||
      compareStrings(a.source?.templatePath ?? '', b.source?.templatePath ?? '') ||
      (a.source?.documentIndex ?? -1) - (b.source?.documentIndex ?? -1) ||
      compareStrings(a.from?.namespace ?? '', b.from?.namespace ?? '') ||
      compareStrings(a.from?.name ?? '', b.from?.name ?? '') ||
      compareStrings(a.to?.namespace ?? '', b.to?.namespace ?? '') ||
      compareStrings(a.to?.name ?? '', b.to?.name ?? ''),
  );

  return {
    schemaVersion: 'helm-cronjob-name-budget/v1',
    status: 'complete',
    limit: HELM_CRONJOB_NAME_LIMIT,
    beforeChart,
    afterChart,
    findings,
    preExisting,
    duplicates,
    diagnostics,
    validationDiagnostics,
    evidenceCeiling: EVIDENCE_LEVEL,
  };
}
