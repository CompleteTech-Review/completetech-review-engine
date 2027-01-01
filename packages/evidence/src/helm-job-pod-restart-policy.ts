import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export interface HelmJobPodRestartPolicyDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly spec?: unknown;
}
export interface HelmJobPodRestartPolicyTemplate {
  readonly path: string;
  readonly documents: readonly HelmJobPodRestartPolicyDocument[];
}
export interface HelmJobPodRestartPolicyRevision {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmJobPodRestartPolicyTemplate[];
}
export interface HelmJobPodRestartPolicySource {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly fieldPath:
    'spec.template.spec.restartPolicy' | 'spec.jobTemplate.spec.template.spec.restartPolicy';
}
export interface HelmJobPodRestartPolicyFinding {
  readonly code: 'allowed-restart-policy-lost';
  readonly apiVersion: 'batch/v1';
  readonly kind: 'Job' | 'CronJob';
  readonly name: string;
  readonly namespace?: string;
  readonly beforePolicy: 'Never' | 'OnFailure';
  readonly afterPolicy?: string;
  readonly podFailurePolicyPresent: boolean;
  readonly source: HelmJobPodRestartPolicySource;
  readonly evidenceLevel: 'static_tool';
}
export type HelmJobPodRestartPolicyDiagnostic =
  | { readonly code: 'render-unavailable'; readonly evidenceLevel: 'static_tool' }
  | {
      readonly code:
        'template-data-unavailable' | 'unknown-restart-policy' | 'ambiguous-resource-identity';
      readonly revision: 'before' | 'after';
      readonly apiVersion: 'batch/v1';
      readonly kind: 'Job' | 'CronJob';
      readonly name: string;
      readonly namespace?: string;
      readonly source?: Omit<HelmJobPodRestartPolicySource, 'fieldPath'>;
      readonly evidenceLevel: 'static_tool';
    };

const LIMIT = 10000;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(v);
const pathValid = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const identity = (d: HelmJobPodRestartPolicyDocument) =>
  JSON.stringify([d.namespace ?? null, d.kind, d.name]);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
type Entry = {
  doc: HelmJobPodRestartPolicyDocument;
  source: Omit<HelmJobPodRestartPolicySource, 'fieldPath'>;
};

function collect(rev: HelmJobPodRestartPolicyRevision): Map<string, Entry[]> {
  if (
    !rev ||
    !rev.chart ||
    !identifier(rev.chart.name) ||
    !identifier(rev.chart.version) ||
    !identifier(rev.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(rev.completeness) ||
    !Array.isArray(rev.templates) ||
    rev.templates.length > LIMIT
  )
    invalid();
  const result = new Map<string, Entry[]>();
  const sources = new Set<string>();
  let count = 0;
  for (const t of rev.templates) {
    if (!t || !pathValid(t.path) || !Array.isArray(t.documents)) invalid();
    count += t.documents.length;
    if (count > LIMIT) invalid();
    for (const d of t.documents) {
      if (
        !d ||
        !Number.isSafeInteger(d.documentIndex) ||
        d.documentIndex < 0 ||
        !identifier(d.apiVersion) ||
        !identifier(d.kind) ||
        !identifier(d.name) ||
        (d.namespace !== undefined && !identifier(d.namespace))
      )
        invalid();
      const loc = JSON.stringify([t.path, d.documentIndex]);
      if (sources.has(loc)) invalid();
      sources.add(loc);
      if (d.apiVersion !== 'batch/v1' || (d.kind !== 'Job' && d.kind !== 'CronJob')) continue;
      const entry = { doc: d, source: { templatePath: t.path, documentIndex: d.documentIndex } };
      const key = identity(d);
      result.set(key, [...(result.get(key) ?? []), entry]);
    }
  }
  return result;
}
function podData(d: HelmJobPodRestartPolicyDocument):
  | {
      policy: unknown;
      failurePolicy: boolean;
      fieldPath: HelmJobPodRestartPolicySource['fieldPath'];
    }
  | undefined {
  if (!record(d.spec)) return undefined;
  const cron = d.kind === 'CronJob';
  const pod = cron
    ? record(d.spec.jobTemplate) &&
      record(d.spec.jobTemplate.spec) &&
      record(d.spec.jobTemplate.spec.template) &&
      record(d.spec.jobTemplate.spec.template.spec)
      ? d.spec.jobTemplate.spec.template.spec
      : undefined
    : record(d.spec.template) && record(d.spec.template.spec)
      ? d.spec.template.spec
      : undefined;
  if (!pod) return undefined;
  return {
    policy: pod.restartPolicy,
    failurePolicy: pod.podFailurePolicy !== undefined,
    fieldPath: cron
      ? 'spec.jobTemplate.spec.template.spec.restartPolicy'
      : 'spec.template.spec.restartPolicy',
  };
}
const allowed = (policy: unknown, failure: boolean) =>
  policy === 'Never' || (policy === 'OnFailure' && !failure);

/** Compares retained batch/v1 Job and CronJob pod restart policies using normalized render data. */
export function compareHelmJobPodRestartPolicy(input: {
  readonly before: HelmJobPodRestartPolicyRevision;
  readonly after: HelmJobPodRestartPolicyRevision;
}): {
  readonly findings: readonly HelmJobPodRestartPolicyFinding[];
  readonly diagnostics: readonly HelmJobPodRestartPolicyDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (!input?.before || !input?.after) invalid();
  const before = collect(input.before);
  const after = collect(input.after);
  if (input.before.chart.name !== input.after.chart.name) invalid();
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return {
      findings: [],
      diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  const findings: HelmJobPodRestartPolicyFinding[] = [];
  const diagnostics: HelmJobPodRestartPolicyDiagnostic[] = [];
  for (const rev of ['before', 'after'] as const) {
    const map = rev === 'before' ? before : after;
    for (const entries of map.values())
      if (entries.length > 1) {
        for (const e of entries)
          diagnostics.push({
            code: 'ambiguous-resource-identity',
            revision: rev,
            apiVersion: 'batch/v1',
            kind: e.doc.kind as 'Job' | 'CronJob',
            name: e.doc.name,
            ...(e.doc.namespace === undefined ? {} : { namespace: e.doc.namespace }),
            source: e.source,
            evidenceLevel: 'static_tool',
          });
      }
  }
  for (const [key, oldEntries] of before) {
    const newEntries = after.get(key);
    if (oldEntries.length !== 1 || !newEntries || newEntries.length !== 1) continue;
    const old = oldEntries[0]!;
    const current = newEntries[0]!;
    const oldData = podData(old.doc);
    const newData = podData(current.doc);
    for (const [revision, entry, data] of [
      ['before', old, oldData],
      ['after', current, newData],
    ] as const) {
      if (!data)
        diagnostics.push({
          code: 'template-data-unavailable',
          revision,
          apiVersion: 'batch/v1',
          kind: entry.doc.kind as 'Job' | 'CronJob',
          name: entry.doc.name,
          ...(entry.doc.namespace === undefined ? {} : { namespace: entry.doc.namespace }),
          source: entry.source,
          evidenceLevel: 'static_tool',
        });
      else if (
        data.policy !== undefined &&
        data.policy !== 'Always' &&
        data.policy !== 'Never' &&
        data.policy !== 'OnFailure'
      )
        diagnostics.push({
          code: 'unknown-restart-policy',
          revision,
          apiVersion: 'batch/v1',
          kind: entry.doc.kind as 'Job' | 'CronJob',
          name: entry.doc.name,
          ...(entry.doc.namespace === undefined ? {} : { namespace: entry.doc.namespace }),
          source: entry.source,
          evidenceLevel: 'static_tool',
        });
    }
    if (
      !oldData ||
      !newData ||
      (oldData.policy !== undefined &&
        !['Always', 'Never', 'OnFailure'].includes(oldData.policy as string)) ||
      (newData.policy !== undefined &&
        !['Always', 'Never', 'OnFailure'].includes(newData.policy as string))
    )
      continue;
    const oldPolicy = oldData.policy ?? 'Always';
    const newPolicy = newData.policy ?? 'Always';
    if (!allowed(oldPolicy, oldData.failurePolicy) || allowed(newPolicy, newData.failurePolicy))
      continue;
    findings.push({
      code: 'allowed-restart-policy-lost',
      apiVersion: 'batch/v1',
      kind: current.doc.kind as 'Job' | 'CronJob',
      name: current.doc.name,
      ...(current.doc.namespace === undefined ? {} : { namespace: current.doc.namespace }),
      beforePolicy: oldPolicy as 'Never' | 'OnFailure',
      ...(newData.policy === undefined ? {} : { afterPolicy: newData.policy as string }),
      podFailurePolicyPresent: newData.failurePolicy,
      source: { ...current.source, fieldPath: newData.fieldPath },
      evidenceLevel: 'static_tool',
    });
  }
  findings.sort((a, b) => cmp(a.namespace ?? '', b.namespace ?? '') || cmp(a.name, b.name));
  diagnostics.sort((a, b) => {
    if (a.code === 'render-unavailable' || b.code === 'render-unavailable')
      return cmp(a.code, b.code);
    return (
      cmp(a.code, b.code) ||
      cmp(a.namespace ?? '', b.namespace ?? '') ||
      cmp(a.name, b.name) ||
      cmp(a.revision, b.revision)
    );
  });
  return { findings, diagnostics, evidenceCeiling: 'static_tool' };
}
