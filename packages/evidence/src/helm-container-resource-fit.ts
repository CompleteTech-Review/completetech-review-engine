import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_CONTAINER_RESOURCE_FIT_LIMITS = {
  maxTemplates: 10000,
  maxDocuments: 10000,
  maxContainersPerWorkload: 256,
  maxFindings: 10000,
  maxDiagnostics: 10000,
} as const;

export type HelmContainerResource = 'cpu' | 'memory';
export type HelmContainerKind = 'containers' | 'initContainers';

export interface HelmNormalizedQuantity {
  readonly magnitude: number;
  readonly unit: string;
}

export interface HelmContainerResourceFitContainer {
  readonly name: string;
  readonly requests?: Partial<Record<HelmContainerResource, HelmNormalizedQuantity>>;
  readonly limits?: Partial<Record<HelmContainerResource, HelmNormalizedQuantity>>;
}

export interface HelmContainerResourceFitWorkload {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly containers: readonly HelmContainerResourceFitContainer[];
  readonly initContainers: readonly HelmContainerResourceFitContainer[];
}

export interface HelmContainerResourceFitDocument {
  readonly documentIndex: number;
  readonly workload: HelmContainerResourceFitWorkload;
}

export interface HelmContainerResourceFitFinding {
  readonly code: 'request-exceeds-limit';
  readonly evidenceLevel: 'static_tool';
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly workload: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  };
  readonly container: { readonly kind: HelmContainerKind; readonly name: string };
  readonly resource: HelmContainerResource;
  readonly request: HelmNormalizedQuantity;
  readonly limit: HelmNormalizedQuantity;
}

export type HelmContainerResourceFitDiagnostic =
  | { readonly code: 'render-unavailable'; readonly completeness: 'incomplete' | 'failed' }
  | {
      readonly code: 'quantity-unit-mismatch';
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly workload: {
        readonly apiVersion: string;
        readonly kind: string;
        readonly name: string;
        readonly namespace?: string;
      };
      readonly container: { readonly kind: HelmContainerKind; readonly name: string };
      readonly resource: HelmContainerResource;
      readonly requestUnit: string;
      readonly limitUnit: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmContainerResourceFitResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly findings: readonly HelmContainerResourceFitFinding[];
  readonly diagnostics: readonly HelmContainerResourceFitDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const unitValid = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.:/-]{0,31}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const resources = ['cpu', 'memory'] as const;
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function validQuantity(value: unknown): value is HelmNormalizedQuantity {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.magnitude) &&
    (value.magnitude as number) >= 0 &&
    unitValid(value.unit)
  );
}

function validResourceMap(
  value: unknown,
): value is Partial<Record<HelmContainerResource, HelmNormalizedQuantity>> {
  if (!isRecord(value)) return false;
  return (
    Object.keys(value).every((key) => resources.includes(key as HelmContainerResource)) &&
    resources.every((resource) => value[resource] === undefined || validQuantity(value[resource]))
  );
}

function findingKey(item: HelmContainerResourceFitFinding): string {
  return JSON.stringify([
    item.templatePath,
    item.documentIndex,
    item.workload.apiVersion,
    item.workload.kind,
    item.workload.name,
    item.workload.namespace ?? null,
    item.container.kind,
    item.container.name,
    item.resource,
  ]);
}

function diagnosticKey(item: HelmContainerResourceFitDiagnostic): string {
  if (item.code === 'render-unavailable') return JSON.stringify([item.code, item.completeness]);
  return JSON.stringify([
    item.templatePath,
    item.documentIndex,
    item.workload.apiVersion,
    item.workload.kind,
    item.workload.name,
    item.workload.namespace ?? null,
    item.container.kind,
    item.container.name,
    item.resource,
    item.requestUnit,
    item.limitUnit,
  ]);
}

/** Compares caller-normalized container requests and limits in an offline Helm render. */
export function assessHelmContainerResourceFit(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmContainerResourceFitDocument[];
  }[];
}): HelmContainerResourceFitResult {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_CONTAINER_RESOURCE_FIT_LIMITS.maxTemplates
  )
    throw new Error('invalid normalized input');

  let documentCount = 0;
  const sourceKeys = new Set<string>();
  for (const template of input.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    documentCount += template.documents.length;
    if (documentCount > HELM_CONTAINER_RESOURCE_FIT_LIMITS.maxDocuments)
      throw new Error('invalid normalized input');
    for (const document of template.documents) {
      const workload = document?.workload;
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !workload ||
        !identifier(workload.apiVersion) ||
        !identifier(workload.kind) ||
        !identifier(workload.name) ||
        (workload.namespace !== undefined && !identifier(workload.namespace))
      )
        throw new Error('invalid normalized input');
      const sourceKey = JSON.stringify([template.path, document.documentIndex]);
      if (sourceKeys.has(sourceKey)) throw new Error('invalid normalized input');
      sourceKeys.add(sourceKey);
      for (const containers of [workload.containers, workload.initContainers]) {
        if (
          !Array.isArray(containers) ||
          containers.length > HELM_CONTAINER_RESOURCE_FIT_LIMITS.maxContainersPerWorkload
        )
          throw new Error('invalid normalized input');
        const names = new Set<string>();
        for (const container of containers) {
          if (
            !container ||
            !identifier(container.name) ||
            names.has(container.name) ||
            (container.requests !== undefined && !validResourceMap(container.requests)) ||
            (container.limits !== undefined && !validResourceMap(container.limits))
          )
            throw new Error('invalid normalized input');
          names.add(container.name);
        }
      }
    }
  }

  const chart = { name: input.chart.name, version: input.chart.version };
  const findings: HelmContainerResourceFitFinding[] = [];
  const diagnostics: HelmContainerResourceFitDiagnostic[] = [];
  const addFinding = (finding: HelmContainerResourceFitFinding) => {
    if (findings.length >= HELM_CONTAINER_RESOURCE_FIT_LIMITS.maxFindings)
      throw new Error('resource limit');
    findings.push(finding);
  };
  const addDiagnostic = (diagnostic: HelmContainerResourceFitDiagnostic) => {
    if (diagnostics.length >= HELM_CONTAINER_RESOURCE_FIT_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  if (input.completeness !== 'complete') {
    addDiagnostic({ code: 'render-unavailable', completeness: input.completeness });
  } else {
    for (const template of input.templates) {
      for (const document of template.documents) {
        const workload = document.workload;
        for (const [kind, containers] of [
          ['containers', workload.containers],
          ['initContainers', workload.initContainers],
        ] as const) {
          for (const container of containers) {
            for (const resource of resources) {
              const request = container.requests?.[resource];
              const limit = container.limits?.[resource];
              if (!request || !limit) continue;
              if (request.unit !== limit.unit) {
                addDiagnostic({
                  code: 'quantity-unit-mismatch',
                  templatePath: template.path,
                  documentIndex: document.documentIndex,
                  workload: {
                    apiVersion: workload.apiVersion,
                    kind: workload.kind,
                    name: workload.name,
                    ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
                  },
                  container: { kind, name: container.name },
                  resource,
                  requestUnit: request.unit,
                  limitUnit: limit.unit,
                  evidenceLevel: 'static_tool',
                });
              } else if (request.magnitude > limit.magnitude) {
                addFinding({
                  code: 'request-exceeds-limit',
                  evidenceLevel: 'static_tool',
                  chart,
                  renderRevision: input.renderRevision,
                  templatePath: template.path,
                  documentIndex: document.documentIndex,
                  workload: {
                    apiVersion: workload.apiVersion,
                    kind: workload.kind,
                    name: workload.name,
                    ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
                  },
                  container: { kind, name: container.name },
                  resource,
                  request: { ...request },
                  limit: { ...limit },
                });
              }
            }
          }
        }
      }
    }
  }
  findings.sort((a, b) => compareText(findingKey(a), findingKey(b)));
  diagnostics.sort((a, b) => compareText(diagnosticKey(a), diagnosticKey(b)));
  return {
    chart,
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
