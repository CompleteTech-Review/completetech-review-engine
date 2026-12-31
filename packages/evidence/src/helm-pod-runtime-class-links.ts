import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_RUNTIME_CLASS_LIMITS = {
  maxTemplates: 10000,
  maxDocuments: 10000,
  maxExternalRuntimeClasses: 10000,
  maxFindings: 10000,
  maxDiagnostics: 10000,
} as const;

export type HelmRuntimeClassInventoryCompleteness = 'complete' | 'incomplete';

export type HelmPodSpecPath = 'spec' | 'spec.template.spec' | 'spec.jobTemplate.spec.template.spec';

export interface HelmDecodedTemplate {
  readonly path: string;
  readonly documents: readonly unknown[];
}

export interface HelmExternalRuntimeClass {
  readonly name: string;
}

export interface HelmRuntimeClassResourceIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmRuntimeClassFinding {
  readonly code: 'missing-runtime-class';
  readonly evidenceLevel: 'static_tool';
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: HelmRuntimeClassResourceIdentity;
  readonly podSpecPath: HelmPodSpecPath;
  readonly runtimeClassName: string;
}

export type HelmRuntimeClassConflictSource = 'rendered' | 'external' | 'both';

export type HelmRuntimeClassDiagnostic =
  | { readonly code: 'render-failed' | 'render-incomplete'; readonly evidenceLevel: 'static_tool' }
  | {
      readonly code: 'rendered-runtime-class' | 'external-runtime-class';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmRuntimeClassResourceIdentity;
      readonly podSpecPath: HelmPodSpecPath;
      readonly runtimeClassName: string;
    }
  | {
      readonly code: 'unresolved-runtime-class';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmRuntimeClassResourceIdentity;
      readonly podSpecPath: HelmPodSpecPath;
      readonly runtimeClassName: string;
      readonly reason: 'external-inventory-incomplete';
    }
  | {
      readonly code: 'omitted-default-runtime-class' | 'malformed-runtime-class-reference';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmRuntimeClassResourceIdentity;
      readonly podSpecPath: HelmPodSpecPath;
    }
  | {
      readonly code: 'malformed-pod-spec';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmRuntimeClassResourceIdentity;
      readonly podSpecPath: HelmPodSpecPath;
    }
  | {
      readonly code: 'malformed-runtime-class-definition';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmRuntimeClassResourceIdentity;
      readonly reason: 'cluster-scoped-namespace-set' | 'invalid-name';
    }
  | {
      readonly code: 'conflicting-runtime-class';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly runtimeClassName: string;
      readonly conflictSource: HelmRuntimeClassConflictSource;
      readonly templatePath?: string;
      readonly documentIndex?: number;
      readonly resource?: HelmRuntimeClassResourceIdentity;
      readonly podSpecPath?: HelmPodSpecPath;
    };

export interface HelmPodRuntimeClassLinkResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly externalInventoryCompleteness: HelmRuntimeClassInventoryCompleteness;
  readonly findings: readonly HelmRuntimeClassFinding[];
  readonly diagnostics: readonly HelmRuntimeClassDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (record: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function getRecord(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const child = own(value, key);
  return isRecord(child) ? child : undefined;
}

type PodSpecExtraction =
  | {
      readonly kind: 'ok';
      readonly podSpecPath: HelmPodSpecPath;
      readonly podSpec: Record<string, unknown>;
    }
  | { readonly kind: 'malformed'; readonly podSpecPath: HelmPodSpecPath };

function extractPodSpec(
  doc: Record<string, unknown>,
  apiVersion: string,
  kind: string,
): PodSpecExtraction | undefined {
  if (apiVersion === 'v1' && kind === 'Pod') {
    const rawSpec = own(doc, 'spec');
    if (rawSpec === undefined) return undefined;
    return isRecord(rawSpec)
      ? { kind: 'ok', podSpecPath: 'spec', podSpec: rawSpec }
      : { kind: 'malformed', podSpecPath: 'spec' };
  }
  if (
    (apiVersion === 'apps/v1' &&
      (kind === 'Deployment' ||
        kind === 'ReplicaSet' ||
        kind === 'DaemonSet' ||
        kind === 'StatefulSet')) ||
    (apiVersion === 'batch/v1' && kind === 'Job')
  ) {
    const rawSpec = own(doc, 'spec');
    if (rawSpec === undefined) return undefined;
    if (!isRecord(rawSpec)) return { kind: 'malformed', podSpecPath: 'spec.template.spec' };
    const rawTemplate = own(rawSpec, 'template');
    if (rawTemplate === undefined) return undefined;
    if (!isRecord(rawTemplate)) return { kind: 'malformed', podSpecPath: 'spec.template.spec' };
    const rawPodSpec = own(rawTemplate, 'spec');
    if (rawPodSpec === undefined) return undefined;
    return isRecord(rawPodSpec)
      ? { kind: 'ok', podSpecPath: 'spec.template.spec', podSpec: rawPodSpec }
      : { kind: 'malformed', podSpecPath: 'spec.template.spec' };
  }
  if (apiVersion === 'batch/v1' && kind === 'CronJob') {
    const rawSpec = own(doc, 'spec');
    if (rawSpec === undefined) return undefined;
    if (!isRecord(rawSpec)) {
      return { kind: 'malformed', podSpecPath: 'spec.jobTemplate.spec.template.spec' };
    }
    const rawJobTemplate = own(rawSpec, 'jobTemplate');
    if (rawJobTemplate === undefined) return undefined;
    if (!isRecord(rawJobTemplate)) {
      return { kind: 'malformed', podSpecPath: 'spec.jobTemplate.spec.template.spec' };
    }
    const rawJobSpec = own(rawJobTemplate, 'spec');
    if (rawJobSpec === undefined) return undefined;
    if (!isRecord(rawJobSpec)) {
      return { kind: 'malformed', podSpecPath: 'spec.jobTemplate.spec.template.spec' };
    }
    const rawTemplate = own(rawJobSpec, 'template');
    if (rawTemplate === undefined) return undefined;
    if (!isRecord(rawTemplate)) {
      return { kind: 'malformed', podSpecPath: 'spec.jobTemplate.spec.template.spec' };
    }
    const rawPodSpec = own(rawTemplate, 'spec');
    if (rawPodSpec === undefined) return undefined;
    return isRecord(rawPodSpec)
      ? { kind: 'ok', podSpecPath: 'spec.jobTemplate.spec.template.spec', podSpec: rawPodSpec }
      : { kind: 'malformed', podSpecPath: 'spec.jobTemplate.spec.template.spec' };
  }
  return undefined;
}

function findingSortKey(item: HelmRuntimeClassFinding): string {
  return JSON.stringify([
    item.templatePath,
    item.documentIndex,
    item.resource.apiVersion,
    item.resource.kind,
    item.resource.name,
    item.resource.namespace ?? null,
    item.podSpecPath,
    item.runtimeClassName,
  ]);
}

function diagnosticSortKey(item: HelmRuntimeClassDiagnostic): string {
  if (!('templatePath' in item) || item.templatePath === undefined) {
    const rc = 'runtimeClassName' in item ? item.runtimeClassName : null;
    const conflict = 'conflictSource' in item ? item.conflictSource : null;
    return JSON.stringify([0, item.code, rc, conflict]);
  }
  const resource = item.resource;
  const rc = 'runtimeClassName' in item ? item.runtimeClassName : null;
  const podSpecPath = 'podSpecPath' in item ? (item.podSpecPath ?? null) : null;
  const reason = 'reason' in item ? item.reason : null;
  const conflict = 'conflictSource' in item ? item.conflictSource : null;
  return JSON.stringify([
    1,
    item.templatePath,
    item.documentIndex ?? null,
    item.code,
    resource?.apiVersion ?? null,
    resource?.kind ?? null,
    resource?.name ?? null,
    resource?.namespace ?? null,
    podSpecPath,
    rc,
    reason,
    conflict,
  ]);
}

interface LocatedRuntimeClass {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: HelmRuntimeClassResourceIdentity;
}

/**
 * Validates pod runtimeClassName references in caller-decoded Helm render documents
 * against rendered and caller-supplied external cluster-scoped RuntimeClass inventories.
 * Runs strictly offline: never invokes Helm, contacts Kubernetes, or assumes node availability.
 */
export function validateHelmPodRuntimeClassLinks(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmDecodedTemplate[];
  readonly externalRuntimeClasses?: readonly HelmExternalRuntimeClass[];
  readonly externalInventoryCompleteness?: HelmRuntimeClassInventoryCompleteness;
}): HelmPodRuntimeClassLinkResult {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_RUNTIME_CLASS_LIMITS.maxTemplates ||
    (input.externalRuntimeClasses !== undefined &&
      (!Array.isArray(input.externalRuntimeClasses) ||
        input.externalRuntimeClasses.length >
          HELM_RUNTIME_CLASS_LIMITS.maxExternalRuntimeClasses)) ||
    (input.externalInventoryCompleteness !== undefined &&
      !['complete', 'incomplete'].includes(input.externalInventoryCompleteness)) ||
    (input.externalInventoryCompleteness === 'complete' &&
      input.externalRuntimeClasses === undefined)
  ) {
    throw new Error('invalid normalized input');
  }

  const chart: HelmChartIdentity = { name: input.chart.name, version: input.chart.version };
  const renderRevision = input.renderRevision;
  const externalInventoryCompleteness: HelmRuntimeClassInventoryCompleteness =
    input.externalRuntimeClasses === undefined
      ? 'incomplete'
      : (input.externalInventoryCompleteness ?? 'complete');

  const seenTemplatePaths = new Set<string>();
  let totalDocuments = 0;

  for (const template of input.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      seenTemplatePaths.has(template.path) ||
      !Array.isArray(template.documents) ||
      template.documents.length > HELM_RUNTIME_CLASS_LIMITS.maxDocuments
    ) {
      throw new Error('invalid normalized input');
    }
    seenTemplatePaths.add(template.path);
    totalDocuments += template.documents.length;
    if (totalDocuments > HELM_RUNTIME_CLASS_LIMITS.maxDocuments) {
      throw new Error('invalid normalized input');
    }
  }

  const externalCounts = new Map<string, number>();
  for (const entry of input.externalRuntimeClasses ?? []) {
    if (!entry || !identifier(entry.name)) {
      throw new Error('invalid normalized input');
    }
    externalCounts.set(entry.name, (externalCounts.get(entry.name) ?? 0) + 1);
  }

  if (input.completeness === 'failed') {
    return {
      chart,
      renderRevision,
      completeness: input.completeness,
      externalInventoryCompleteness,
      findings: [],
      diagnostics: [{ code: 'render-failed', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }
  if (input.completeness === 'incomplete') {
    return {
      chart,
      renderRevision,
      completeness: input.completeness,
      externalInventoryCompleteness,
      findings: [],
      diagnostics: [{ code: 'render-incomplete', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  const findings: HelmRuntimeClassFinding[] = [];
  const diagnostics: HelmRuntimeClassDiagnostic[] = [];

  const pushDiagnostic = (diagnostic: HelmRuntimeClassDiagnostic) => {
    if (diagnostics.length >= HELM_RUNTIME_CLASS_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };
  const pushFinding = (finding: HelmRuntimeClassFinding) => {
    if (findings.length >= HELM_RUNTIME_CLASS_LIMITS.maxFindings) {
      throw new Error('resource limit');
    }
    findings.push(finding);
  };

  // Pass 1: collect cluster-scoped node.k8s.io/v1 RuntimeClass definitions.
  const renderedByName = new Map<string, LocatedRuntimeClass[]>();

  for (const template of input.templates) {
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (!isRecord(doc)) continue;

      const apiVersion = own(doc, 'apiVersion');
      const kind = own(doc, 'kind');
      if (apiVersion !== 'node.k8s.io/v1' || kind !== 'RuntimeClass') continue;

      const metadata = getRecord(doc, 'metadata');
      const rawName = metadata ? own(metadata, 'name') : undefined;
      const rawNamespace = metadata ? own(metadata, 'namespace') : undefined;
      const name = identifier(rawName) ? rawName : '<invalid>';

      if (!identifier(rawName)) {
        pushDiagnostic({
          code: 'malformed-runtime-class-definition',
          evidenceLevel: 'static_tool',
          chart,
          renderRevision,
          templatePath: template.path,
          documentIndex,
          resource: {
            apiVersion,
            kind,
            name,
            ...(identifier(rawNamespace) ? { namespace: rawNamespace } : {}),
          },
          reason: 'invalid-name',
        });
        continue;
      }

      if (rawNamespace !== undefined) {
        pushDiagnostic({
          code: 'malformed-runtime-class-definition',
          evidenceLevel: 'static_tool',
          chart,
          renderRevision,
          templatePath: template.path,
          documentIndex,
          resource: {
            apiVersion,
            kind,
            name: rawName,
            ...(identifier(rawNamespace) ? { namespace: rawNamespace } : {}),
          },
          reason: 'cluster-scoped-namespace-set',
        });
        continue;
      }

      const list = renderedByName.get(rawName) ?? [];
      list.push({
        templatePath: template.path,
        documentIndex,
        resource: { apiVersion, kind, name: rawName },
      });
      renderedByName.set(rawName, list);
    }
  }

  // Compute conflicting RuntimeClass names across rendered and external inventories.
  const conflictSources = new Map<string, HelmRuntimeClassConflictSource>();
  const allNames = new Set<string>([...renderedByName.keys(), ...externalCounts.keys()]);

  for (const name of allNames) {
    const renderedList = renderedByName.get(name) ?? [];
    const extCount = externalCounts.get(name) ?? 0;

    let conflictSource: HelmRuntimeClassConflictSource | undefined;
    if (renderedList.length > 0 && extCount > 0) {
      conflictSource = 'both';
    } else if (renderedList.length > 1) {
      conflictSource = 'rendered';
    } else if (extCount > 1) {
      conflictSource = 'external';
    }

    if (conflictSource) {
      conflictSources.set(name, conflictSource);
      for (const located of renderedList) {
        pushDiagnostic({
          code: 'conflicting-runtime-class',
          evidenceLevel: 'static_tool',
          chart,
          renderRevision,
          templatePath: located.templatePath,
          documentIndex: located.documentIndex,
          resource: located.resource,
          runtimeClassName: name,
          conflictSource,
        });
      }
      if (extCount > 1) {
        pushDiagnostic({
          code: 'conflicting-runtime-class',
          evidenceLevel: 'static_tool',
          chart,
          renderRevision,
          runtimeClassName: name,
          conflictSource,
        });
      }
    }
  }

  const bothInventoriesComplete = externalInventoryCompleteness === 'complete';

  // Pass 2: inspect supported Pod and workload pod templates.
  for (const template of input.templates) {
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (!isRecord(doc)) continue;

      const apiVersion = own(doc, 'apiVersion');
      const kind = own(doc, 'kind');
      if (!identifier(apiVersion) || !identifier(kind)) continue;

      const extracted = extractPodSpec(doc, apiVersion, kind);
      if (!extracted) continue;

      const metadata = getRecord(doc, 'metadata');
      const name = metadata ? own(metadata, 'name') : undefined;
      if (!identifier(name)) continue;

      const rawNamespace = metadata ? own(metadata, 'namespace') : undefined;
      if (rawNamespace !== undefined && !identifier(rawNamespace)) continue;

      const resource: HelmRuntimeClassResourceIdentity = {
        apiVersion,
        kind,
        name,
        ...(rawNamespace === undefined ? {} : { namespace: rawNamespace }),
      };

      const baseContext = {
        evidenceLevel: 'static_tool' as const,
        chart,
        renderRevision,
        templatePath: template.path,
        documentIndex,
        resource,
        podSpecPath: extracted.podSpecPath,
      };

      if (extracted.kind === 'malformed') {
        pushDiagnostic({ ...baseContext, code: 'malformed-pod-spec' });
        continue;
      }

      const rawRuntimeClassName = own(extracted.podSpec, 'runtimeClassName');
      if (rawRuntimeClassName === undefined) {
        pushDiagnostic({ ...baseContext, code: 'omitted-default-runtime-class' });
        continue;
      }

      if (!identifier(rawRuntimeClassName)) {
        pushDiagnostic({ ...baseContext, code: 'malformed-runtime-class-reference' });
        continue;
      }

      const conflictSource = conflictSources.get(rawRuntimeClassName);
      if (conflictSource) {
        pushDiagnostic({
          ...baseContext,
          code: 'conflicting-runtime-class',
          runtimeClassName: rawRuntimeClassName,
          conflictSource,
        });
        continue;
      }

      if (renderedByName.has(rawRuntimeClassName)) {
        pushDiagnostic({
          ...baseContext,
          code: 'rendered-runtime-class',
          runtimeClassName: rawRuntimeClassName,
        });
        continue;
      }

      if (externalCounts.has(rawRuntimeClassName)) {
        pushDiagnostic({
          ...baseContext,
          code: 'external-runtime-class',
          runtimeClassName: rawRuntimeClassName,
        });
        continue;
      }

      if (bothInventoriesComplete) {
        pushFinding({
          ...baseContext,
          code: 'missing-runtime-class',
          runtimeClassName: rawRuntimeClassName,
        });
      } else {
        pushDiagnostic({
          ...baseContext,
          code: 'unresolved-runtime-class',
          runtimeClassName: rawRuntimeClassName,
          reason: 'external-inventory-incomplete',
        });
      }
    }
  }

  findings.sort((a, b) => compareText(findingSortKey(a), findingSortKey(b)));
  diagnostics.sort((a, b) => compareText(diagnosticSortKey(a), diagnosticSortKey(b)));

  return {
    chart,
    renderRevision,
    completeness: input.completeness,
    externalInventoryCompleteness,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
