import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export interface HelmCronJobTemplateLabelSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmCronJobTemplateLabelDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly metadataLabels?: Readonly<Record<string, unknown>>;
  readonly jobTemplateMetadataLabels?: Readonly<Record<string, unknown>>;
  readonly podTemplateLabels?: Readonly<Record<string, unknown>>;
}

export interface HelmCronJobTemplateLabelRevision {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmCronJobTemplateLabelDocument[];
  }[];
}

export interface HelmCronJobRequiredLabelSelector {
  readonly name: string;
  readonly namespace?: string;
  /** Explicit, normalized Kubernetes equality requirements. */
  readonly matchLabels: Readonly<Record<string, string>>;
}

export interface HelmCronJobTemplateLabelLoss {
  readonly code: 'required-job-label-missing';
  readonly apiVersion: 'batch/v1';
  readonly kind: 'CronJob';
  readonly name: string;
  readonly namespace?: string;
  readonly lostKeys: readonly string[];
  readonly beforeSource: HelmCronJobTemplateLabelSource;
  readonly afterSource: HelmCronJobTemplateLabelSource;
  readonly evidenceLevel: 'static_tool';
}

export type HelmCronJobTemplateLabelDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly revision: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'ambiguous-cronjob-identity';
      readonly revision: 'before' | 'after';
      readonly name: string;
      readonly namespace?: string;
      readonly locations: readonly HelmCronJobTemplateLabelSource[];
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmCronJobTemplateLabelLossResult {
  readonly changes: readonly HelmCronJobTemplateLabelLoss[];
  readonly diagnostics: readonly HelmCronJobTemplateLabelDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const identity = (x: { readonly namespace?: string; readonly name: string }) =>
  JSON.stringify([x.namespace ?? null, x.name]);
const loc = (path: string, documentIndex: number): HelmCronJobTemplateLabelSource => ({
  templatePath: path,
  documentIndex,
});
const compareLocation = (a: HelmCronJobTemplateLabelSource, b: HelmCronJobTemplateLabelSource) =>
  compare(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;
const validLabels = (
  labels: unknown,
  optional = true,
): labels is Readonly<Record<string, unknown>> =>
  (labels === undefined && optional) ||
  (plain(labels) &&
    Object.entries(labels).every(([key, value]) => identifier(key) && typeof value === 'string'));

interface Entry {
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmCronJobTemplateLabelSource;
  readonly jobLabels: Readonly<Record<string, unknown>>;
  readonly carriedLabels: Readonly<Record<string, unknown>>;
}

function collect(revision: HelmCronJobTemplateLabelRevision): Map<string, Entry[]> {
  if (
    !revision ||
    !revision.chart ||
    !identifier(revision.chart.name) ||
    !identifier(revision.chart.version) ||
    !identifier(revision.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(revision.completeness) ||
    !Array.isArray(revision.templates) ||
    revision.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');
  let count = 0;
  const sources = new Set<string>();
  const result = new Map<string, Entry[]>();
  for (const template of revision.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    count += template.documents.length;
    if (count > LIMIT) throw new Error('invalid normalized input');
    for (const doc of template.documents) {
      if (
        !doc ||
        !Number.isSafeInteger(doc.documentIndex) ||
        doc.documentIndex < 0 ||
        !identifier(doc.apiVersion) ||
        !identifier(doc.kind) ||
        !identifier(doc.name) ||
        (doc.namespace !== undefined && !identifier(doc.namespace)) ||
        !validLabels(doc.metadataLabels) ||
        !validLabels(doc.jobTemplateMetadataLabels) ||
        !validLabels(doc.podTemplateLabels)
      )
        throw new Error('invalid normalized input');
      const sourceKey = JSON.stringify([template.path, doc.documentIndex]);
      if (sources.has(sourceKey)) throw new Error('invalid normalized input');
      sources.add(sourceKey);
      if (doc.apiVersion !== 'batch/v1' || doc.kind !== 'CronJob') continue;
      const entry: Entry = {
        name: doc.name,
        ...(doc.namespace === undefined ? {} : { namespace: doc.namespace }),
        source: loc(template.path, doc.documentIndex),
        jobLabels: doc.jobTemplateMetadataLabels ?? {},
        carriedLabels: { ...(doc.metadataLabels ?? {}), ...(doc.podTemplateLabels ?? {}) },
      };
      const key = identity(entry);
      result.set(key, [...(result.get(key) ?? []), entry]);
    }
  }
  return result;
}

/** Compares caller supplied equality selectors with retained CronJob generated Job labels. */
export function compareHelmCronJobTemplateLabelLoss(input: {
  readonly before: HelmCronJobTemplateLabelRevision;
  readonly after: HelmCronJobTemplateLabelRevision;
  readonly requiredSelectors: readonly HelmCronJobRequiredLabelSelector[];
}): HelmCronJobTemplateLabelLossResult {
  if (
    !input?.before ||
    !input.after ||
    !Array.isArray(input.requiredSelectors) ||
    input.requiredSelectors.length > LIMIT ||
    input.before.chart?.name !== input.after.chart?.name
  )
    throw new Error('invalid normalized input');
  const selectors = new Map<string, HelmCronJobRequiredLabelSelector>();
  for (const selector of input.requiredSelectors) {
    if (
      !selector ||
      !identifier(selector.name) ||
      (selector.namespace !== undefined && !identifier(selector.namespace)) ||
      !plain(selector.matchLabels) ||
      Object.keys(selector.matchLabels).length === 0 ||
      !Object.entries(selector.matchLabels).every(
        ([key, value]) => identifier(key) && typeof value === 'string' && value.length > 0,
      )
    )
      throw new Error('invalid normalized input');
    const key = identity(selector);
    if (selectors.has(key)) throw new Error('invalid normalized input');
    selectors.set(key, selector);
  }
  const before = collect(input.before);
  const after = collect(input.after);
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      changes: [],
      diagnostics: [
        ...(input.before.completeness === 'complete'
          ? []
          : [
              {
                code: 'render-unavailable' as const,
                revision: 'before' as const,
                evidenceLevel: 'static_tool' as const,
              },
            ]),
        ...(input.after.completeness === 'complete'
          ? []
          : [
              {
                code: 'render-unavailable' as const,
                revision: 'after' as const,
                evidenceLevel: 'static_tool' as const,
              },
            ]),
      ],
      evidenceCeiling: 'static_tool',
    };
  }
  const diagnostics: HelmCronJobTemplateLabelDiagnostic[] = [];
  const ambiguous = new Set<string>();
  for (const [revision, groups] of [
    ['before', before],
    ['after', after],
  ] as const) {
    for (const [key, entries] of groups)
      if (entries.length > 1) {
        ambiguous.add(key);
        const sample = entries[0]!;
        diagnostics.push({
          code: 'ambiguous-cronjob-identity',
          revision,
          name: sample.name,
          ...(sample.namespace === undefined ? {} : { namespace: sample.namespace }),
          locations: entries.map((entry) => entry.source).sort(compareLocation),
          evidenceLevel: 'static_tool',
        });
      }
  }
  const changes: HelmCronJobTemplateLabelLoss[] = [];
  for (const [key, selector] of selectors) {
    const previous = before.get(key);
    const current = after.get(key);
    if (
      !previous ||
      previous.length !== 1 ||
      !current ||
      current.length !== 1 ||
      ambiguous.has(key)
    )
      continue;
    const prior = previous[0]!;
    const next = current[0]!;
    const keys = Object.keys(selector.matchLabels).sort(compare);
    if (!keys.every((labelKey) => prior.jobLabels[labelKey] === selector.matchLabels[labelKey]))
      continue;
    const lostKeys = keys.filter(
      (labelKey) =>
        next.jobLabels[labelKey] !== selector.matchLabels[labelKey] &&
        next.carriedLabels[labelKey] === selector.matchLabels[labelKey],
    );
    if (!lostKeys.length) continue;
    changes.push({
      code: 'required-job-label-missing',
      apiVersion: 'batch/v1',
      kind: 'CronJob',
      name: prior.name,
      ...(prior.namespace === undefined ? {} : { namespace: prior.namespace }),
      lostKeys,
      beforeSource: prior.source,
      afterSource: next.source,
      evidenceLevel: 'static_tool',
    });
  }
  changes.sort((a, b) => compare(a.namespace ?? '', b.namespace ?? '') || compare(a.name, b.name));
  diagnostics.sort((a, b) => {
    const aNamespace = 'namespace' in a ? (a.namespace ?? '') : '';
    const bNamespace = 'namespace' in b ? (b.namespace ?? '') : '';
    const aName = 'name' in a ? a.name : '';
    const bName = 'name' in b ? b.name : '';
    return (
      compare(a.code, b.code) ||
      compare(aNamespace, bNamespace) ||
      compare(aName, bName) ||
      (a.revision === b.revision ? 0 : a.revision === 'before' ? -1 : 1)
    );
  });
  return { changes, diagnostics, evidenceCeiling: 'static_tool' };
}
