import {
  projectManifestValidation,
  type ManifestReportEntry,
  type ManifestResource,
} from './manifest-validation-evidence.js';

export interface HelmChartIdentity {
  readonly name: string;
  readonly version: string;
}
export interface HelmTemplateInventory {
  readonly path: string;
  readonly documents: readonly ManifestResource[];
}
export type HelmRenderCompleteness = 'complete' | 'incomplete' | 'failed';

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const resourceValid = (value: ManifestResource): boolean =>
  Boolean(
    value &&
    Number.isSafeInteger(value.documentIndex) &&
    value.documentIndex >= 0 &&
    identifier(value.apiVersion) &&
    identifier(value.kind) &&
    identifier(value.name) &&
    (value.namespace === undefined || identifier(value.namespace)),
  );
const documentKey = (path: string, index: number) => JSON.stringify([path, index]);
const identityKey = (resource: ManifestResource) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);

/** Projects normalized kubeconform results only after binding them to this trusted render. */
export function projectHelmRenderInventory(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmTemplateInventory[];
  readonly validation: {
    readonly chart: HelmChartIdentity;
    readonly renderRevision: string;
    readonly report: readonly ManifestReportEntry[];
  };
}) {
  if (
    !input ||
    !input.chart ||
    !input.validation ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > LIMIT ||
    !input.validation.chart ||
    input.validation.chart.name !== input.chart.name ||
    input.validation.chart.version !== input.chart.version ||
    input.validation.renderRevision !== input.renderRevision ||
    !Array.isArray(input.validation.report) ||
    input.validation.report.length > LIMIT
  )
    throw new Error('invalid normalized input');

  let documentCount = 0;
  const sources = new Map<string, { templatePath: string; documentIndex: number }>();
  const identities = new Map<string, string>();
  const inventory = input.templates.map((template) => {
    if (
      !template ||
      !pathValid(template.path) ||
      !Array.isArray(template.documents) ||
      template.documents.length > LIMIT
    )
      throw new Error('invalid normalized input');
    documentCount += template.documents.length;
    if (documentCount > LIMIT) throw new Error('invalid normalized input');
    for (const resource of template.documents) {
      if (!resourceValid(resource)) throw new Error('invalid normalized input');
      const key = documentKey(template.path, resource.documentIndex);
      if (sources.has(key)) throw new Error('invalid normalized input');
      sources.set(key, { templatePath: template.path, documentIndex: resource.documentIndex });
      identities.set(key, identityKey(resource));
    }
    return { path: template.path, resources: template.documents };
  });

  for (const entry of input.validation.report) {
    if (!entry || !pathValid(entry.path) || !resourceValid(entry))
      throw new Error('invalid normalized input');
    const key = documentKey(entry.path, entry.documentIndex);
    const identity = identityKey(entry);
    const prior = identities.get(key);
    if (prior !== undefined && prior !== identity) throw new Error('invalid normalized input');
    identities.set(key, identity);
  }

  const projection = projectManifestValidation({ inventory, report: input.validation.report });
  return {
    chart: { name: input.chart.name, version: input.chart.version },
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    resources: projection.resources.map((resource) => ({
      ...resource,
      source: sources.get(documentKey(resource.path, resource.documentIndex))!,
    })),
    diagnostics: projection.diagnostics,
  };
}
