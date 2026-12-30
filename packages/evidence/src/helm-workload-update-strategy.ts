export interface HelmWorkloadUpdateStrategyDocument {
  readonly documentIndex: number;
  readonly workload: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    /** The normalized `spec.updateStrategy` for a StatefulSet or `spec.strategy` for a Deployment. */
    readonly strategy?: unknown;
  };
}

export type HelmWorkloadUpdateStrategyCompleteness = 'complete' | 'incomplete' | 'failed';

const LIMIT = 10_000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);

/** Checks explicit Deployment and StatefulSet strategy combinations in a normalized Helm render. */
export function inspectHelmWorkloadUpdateStrategies(input: {
  readonly chart: { readonly name: string; readonly version: string };
  readonly renderRevision: string;
  readonly completeness: HelmWorkloadUpdateStrategyCompleteness;
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmWorkloadUpdateStrategyDocument[];
  }[];
}) {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');

  let documentCount = 0;
  const sourceCoordinates = new Set<string>();
  for (const template of input.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    documentCount += template.documents.length;
    if (documentCount > LIMIT) throw new Error('invalid normalized input');
    for (const document of template.documents) {
      const workload = document?.workload;
      if (
        !Number.isSafeInteger(document?.documentIndex) ||
        document.documentIndex < 0 ||
        !workload ||
        !identifier(workload.apiVersion) ||
        !identifier(workload.kind) ||
        !identifier(workload.name) ||
        (workload.namespace !== undefined && !identifier(workload.namespace))
      )
        throw new Error('invalid normalized input');
      const coordinate = sourceKey(template.path, document.documentIndex);
      if (sourceCoordinates.has(coordinate)) throw new Error('invalid normalized input');
      sourceCoordinates.add(coordinate);
      if (workload.strategy !== undefined) {
        if (
          workload.strategy === null ||
          typeof workload.strategy !== 'object' ||
          Array.isArray(workload.strategy)
        )
          throw new Error('invalid normalized input');
        const type = (workload.strategy as Record<string, unknown>).type;
        if (type !== undefined && typeof type !== 'string')
          throw new Error('invalid normalized input');
      }
    }
  }

  type Finding = {
    code: 'incompatible-update-strategy-settings';
    chart: { name: string; version: string };
    workload: { apiVersion: string; kind: string; name: string; namespace?: string };
    source: { templatePath: string; documentIndex: number };
    strategyType: 'Recreate' | 'OnDelete';
    setting: 'rollingUpdate';
    evidenceLevel: 'static_tool';
  };
  const findings: Finding[] = [];
  if (input.completeness === 'complete') {
    for (const template of input.templates) {
      for (const document of template.documents) {
        const workload = document.workload;
        if (
          workload.apiVersion !== 'apps/v1' ||
          (workload.kind !== 'Deployment' && workload.kind !== 'StatefulSet') ||
          workload.strategy === undefined
        )
          continue;
        const strategy = workload.strategy as Record<string, unknown>;
        const strategyType = strategy.type;
        const conflicts =
          (workload.kind === 'Deployment' && strategyType === 'Recreate') ||
          (workload.kind === 'StatefulSet' && strategyType === 'OnDelete');
        if (!conflicts || !Object.hasOwn(strategy, 'rollingUpdate')) continue;
        findings.push({
          code: 'incompatible-update-strategy-settings',
          chart: { name: input.chart.name, version: input.chart.version },
          workload: {
            apiVersion: workload.apiVersion,
            kind: workload.kind,
            name: workload.name,
            ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
          },
          source: { templatePath: template.path, documentIndex: document.documentIndex },
          strategyType: strategyType as 'Recreate' | 'OnDelete',
          setting: 'rollingUpdate',
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    chart: { name: input.chart.name, version: input.chart.version },
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    findings,
    diagnostics:
      input.completeness === 'complete'
        ? []
        : [
            {
              code: 'render-unavailable' as const,
              completeness: input.completeness,
              evidenceLevel: 'static_tool' as const,
            },
          ],
    evidenceCeiling: 'static_tool' as const,
  };
}
