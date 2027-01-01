/** Offline comparison of autoscaling/v2 HPA metric sources across revisions. */
export const HPA_METRIC_SOURCE_LOSS_VERSION = '1.0.0';

const MAX_CHANGES = 100;
const MAX_METRICS = 100;
const MAX_FILE_LENGTH = 1024;
const MAX_SELECTOR_LABELS = 100;
const SHA_PATTERN = /^[a-f0-9]{40}$/;

export interface HpaMetricManifestChange {
  readonly file: string;
  readonly line?: number;
  readonly manifest: unknown;
}

export interface HpaMetricRevisionSnapshot {
  readonly sha: string;
  readonly changes: readonly HpaMetricManifestChange[];
}

export interface CompareHpaMetricSourceLossInput {
  readonly base: HpaMetricRevisionSnapshot;
  readonly head: HpaMetricRevisionSnapshot;
}

export type HpaMetricSourceType = 'Resource' | 'ContainerResource' | 'Pods' | 'Object' | 'External';

export type HpaMetricSourceLossCode = 'metric-source-removed' | 'target-changed' | 'inconclusive';

export type HpaMetricSourceLossReason =
  | 'missing-identity'
  | 'duplicate-object'
  | 'invalid-target'
  | 'metrics-omitted'
  | 'invalid-metrics'
  | 'metrics-limit-exceeded'
  | 'invalid-metric'
  | 'unsupported-metric-type'
  | 'invalid-metric-identity'
  | 'unsupported-selector';

export interface HpaMetricDescribedObject {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
}

export interface HpaMetricSourceIdentity {
  readonly type: HpaMetricSourceType;
  readonly name: string;
  readonly container?: string;
  readonly describedObject?: HpaMetricDescribedObject;
  readonly matchLabels?: readonly (readonly [string, string])[];
}

export interface HpaMetricSourceLossObservation {
  readonly code: HpaMetricSourceLossCode;
  readonly reason?: HpaMetricSourceLossReason;
  readonly namespace?: string;
  readonly name?: string;
  readonly file: string;
  readonly line?: number;
  readonly baseSha: string;
  readonly headSha: string;
  readonly metricIndex?: number;
  readonly source?: HpaMetricSourceIdentity;
  readonly evidenceLevel: 'model_inferred';
  readonly explanation: string;
}

interface ScaleTarget {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
}

interface ParsedMetricSource {
  readonly key: string;
  readonly index: number;
  readonly identity: HpaMetricSourceIdentity;
}

interface MetricIssue {
  readonly reason: HpaMetricSourceLossReason;
  readonly metricIndex?: number;
}

interface ParsedMetrics {
  readonly ok: boolean;
  readonly sources: readonly ParsedMetricSource[];
  readonly issues: readonly MetricIssue[];
  readonly hasUnparsedEntry: boolean;
}

interface ParsedHpaEntry {
  readonly namespace: string;
  readonly name: string;
  readonly file: string;
  readonly line?: number;
  readonly target: ScaleTarget | null;
  readonly metrics: unknown;
}

const EXPLANATIONS = {
  'metric-source-removed':
    'An explicit autoscaling/v2 metric source declared in the base revision is absent from the head revision.',
  'target-changed':
    'The scaleTargetRef differs between revisions; metric source comparison is suppressed.',
  'missing-identity':
    'metadata.namespace and metadata.name must both be nonempty strings to match across revisions.',
  'duplicate-object':
    'Multiple autoscaling/v2 HorizontalPodAutoscaler entries share this namespace and name within a revision.',
  'invalid-target':
    'spec.scaleTargetRef is incomplete or invalid in one or both revisions; metric source comparison is suppressed.',
  'metrics-omitted':
    'spec.metrics is omitted, null or empty in one or both revisions; effective metrics may involve defaults and comparison is inconclusive.',
  'invalid-metrics':
    'spec.metrics is not an array in one or both revisions; metric source comparison is inconclusive.',
  'metrics-limit-exceeded':
    'spec.metrics exceeds the offline limit of 100 entries in one or both revisions; metric source comparison is inconclusive.',
  'invalid-metric': 'A metric entry is not an object; affected source comparison is inconclusive.',
  'unsupported-metric-type':
    'A metric entry uses a type outside Resource, ContainerResource, Pods, Object and External; affected source comparison is inconclusive.',
  'invalid-metric-identity':
    'A metric entry omits required identity fields for its source type; affected source comparison is inconclusive.',
  'unsupported-selector':
    'A metric selector uses unsupported expressions, unknown fields, non-string label values or exceeds label bounds; affected source comparison is inconclusive.',
} as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseTarget(spec: Record<string, unknown> | null): ScaleTarget | null {
  const ref = asRecord(spec?.scaleTargetRef);
  if (
    !ref ||
    !isNonemptyString(ref.apiVersion) ||
    !isNonemptyString(ref.kind) ||
    !isNonemptyString(ref.name)
  ) {
    return null;
  }
  return { apiVersion: ref.apiVersion, kind: ref.kind, name: ref.name };
}

function targetsMatch(a: ScaleTarget, b: ScaleTarget): boolean {
  return a.apiVersion === b.apiVersion && a.kind === b.kind && a.name === b.name;
}

function validateRevision(value: unknown): asserts value is HpaMetricRevisionSnapshot {
  const rev = asRecord(value);
  if (
    !rev ||
    typeof rev.sha !== 'string' ||
    !SHA_PATTERN.test(rev.sha) ||
    !Array.isArray(rev.changes) ||
    rev.changes.length > MAX_CHANGES
  ) {
    throw new Error('invalid HPA metric source loss input');
  }
  for (const item of rev.changes) {
    const change = asRecord(item);
    if (
      !change ||
      typeof change.file !== 'string' ||
      change.file.length > MAX_FILE_LENGTH ||
      change.file.trim().length === 0 ||
      (change.line !== undefined &&
        (!Number.isSafeInteger(change.line) || (change.line as number) < 1))
    ) {
      throw new Error('invalid HPA metric source loss input');
    }
  }
}

function indexRevision(changes: readonly HpaMetricManifestChange[]): {
  readonly entries: ReadonlyMap<string, ParsedHpaEntry>;
  readonly duplicates: ReadonlySet<string>;
  readonly missingIdentity: readonly HpaMetricManifestChange[];
} {
  const entries = new Map<string, ParsedHpaEntry>();
  const duplicates = new Set<string>();
  const missingIdentity: HpaMetricManifestChange[] = [];

  for (const change of changes) {
    const manifest = asRecord(change.manifest);
    if (
      !manifest ||
      manifest.apiVersion !== 'autoscaling/v2' ||
      manifest.kind !== 'HorizontalPodAutoscaler'
    ) {
      continue;
    }
    const metadata = asRecord(manifest.metadata);
    const namespace = metadata?.namespace;
    const name = metadata?.name;
    if (!isNonemptyString(namespace) || !isNonemptyString(name)) {
      missingIdentity.push(change);
      continue;
    }
    const key = JSON.stringify([namespace, name]);
    if (entries.has(key)) {
      duplicates.add(key);
      continue;
    }
    const spec = asRecord(manifest.spec);
    entries.set(key, {
      namespace,
      name,
      file: change.file,
      ...(change.line === undefined ? {} : { line: change.line }),
      target: parseTarget(spec),
      metrics: spec?.metrics,
    });
  }

  return { entries, duplicates, missingIdentity };
}

type SelectorResult =
  | { readonly ok: true; readonly matchLabels: readonly (readonly [string, string])[] | undefined }
  | { readonly ok: false };

function parseSelector(value: unknown): SelectorResult {
  if (value === undefined || value === null) {
    return { ok: true, matchLabels: undefined };
  }
  const selector = asRecord(value);
  if (!selector) return { ok: false };

  for (const key of Object.keys(selector)) {
    if (key !== 'matchLabels' && key !== 'matchExpressions') {
      return { ok: false };
    }
  }

  if (selector.matchExpressions !== undefined && selector.matchExpressions !== null) {
    if (!Array.isArray(selector.matchExpressions) || selector.matchExpressions.length > 0) {
      return { ok: false };
    }
  }

  if (selector.matchLabels === undefined || selector.matchLabels === null) {
    return { ok: true, matchLabels: undefined };
  }

  const labels = asRecord(selector.matchLabels);
  if (!labels) return { ok: false };

  const entries = Object.entries(labels);
  if (entries.length > MAX_SELECTOR_LABELS) return { ok: false };

  const normalized: [string, string][] = [];
  for (const [k, v] of entries) {
    if (!isNonemptyString(k) || typeof v !== 'string') {
      return { ok: false };
    }
    normalized.push([k, v]);
  }
  normalized.sort((a, b) => compareStrings(a[0], b[0]));

  return { ok: true, matchLabels: normalized.length > 0 ? normalized : undefined };
}

function sourceKey(identity: HpaMetricSourceIdentity): string {
  return JSON.stringify([
    identity.type,
    identity.name,
    identity.container ?? null,
    identity.describedObject
      ? [
          identity.describedObject.apiVersion,
          identity.describedObject.kind,
          identity.describedObject.name,
        ]
      : null,
    identity.matchLabels ?? [],
  ]);
}

function parseMetricEntry(
  raw: unknown,
  index: number,
):
  | { readonly ok: true; readonly source: ParsedMetricSource }
  | { readonly ok: false; readonly reason: HpaMetricSourceLossReason } {
  const entry = asRecord(raw);
  if (!entry) return { ok: false, reason: 'invalid-metric' };

  const type = entry.type;
  if (type === 'Resource') {
    const resource = asRecord(entry.resource);
    if (!resource || !isNonemptyString(resource.name)) {
      return { ok: false, reason: 'invalid-metric-identity' };
    }
    const identity: HpaMetricSourceIdentity = { type: 'Resource', name: resource.name };
    return { ok: true, source: { key: sourceKey(identity), index, identity } };
  }

  if (type === 'ContainerResource') {
    const containerResource = asRecord(entry.containerResource);
    if (
      !containerResource ||
      !isNonemptyString(containerResource.name) ||
      !isNonemptyString(containerResource.container)
    ) {
      return { ok: false, reason: 'invalid-metric-identity' };
    }
    const identity: HpaMetricSourceIdentity = {
      type: 'ContainerResource',
      name: containerResource.name,
      container: containerResource.container,
    };
    return { ok: true, source: { key: sourceKey(identity), index, identity } };
  }

  if (type === 'Pods' || type === 'External') {
    const body = asRecord(type === 'Pods' ? entry.pods : entry.external);
    const metric = asRecord(body?.metric);
    if (!metric || !isNonemptyString(metric.name)) {
      return { ok: false, reason: 'invalid-metric-identity' };
    }
    const selector = parseSelector(metric.selector);
    if (!selector.ok) {
      return { ok: false, reason: 'unsupported-selector' };
    }
    const identity: HpaMetricSourceIdentity = {
      type,
      name: metric.name,
      ...(selector.matchLabels ? { matchLabels: selector.matchLabels } : {}),
    };
    return { ok: true, source: { key: sourceKey(identity), index, identity } };
  }

  if (type === 'Object') {
    const object = asRecord(entry.object);
    const metric = asRecord(object?.metric);
    const described = asRecord(object?.describedObject);
    if (
      !metric ||
      !isNonemptyString(metric.name) ||
      !described ||
      !isNonemptyString(described.apiVersion) ||
      !isNonemptyString(described.kind) ||
      !isNonemptyString(described.name)
    ) {
      return { ok: false, reason: 'invalid-metric-identity' };
    }
    const selector = parseSelector(metric.selector);
    if (!selector.ok) {
      return { ok: false, reason: 'unsupported-selector' };
    }
    const identity: HpaMetricSourceIdentity = {
      type: 'Object',
      name: metric.name,
      describedObject: {
        apiVersion: described.apiVersion,
        kind: described.kind,
        name: described.name,
      },
      ...(selector.matchLabels ? { matchLabels: selector.matchLabels } : {}),
    };
    return { ok: true, source: { key: sourceKey(identity), index, identity } };
  }

  return { ok: false, reason: 'unsupported-metric-type' };
}

function parseMetricsList(raw: unknown): ParsedMetrics {
  if (raw === undefined || raw === null) {
    return {
      ok: false,
      sources: [],
      issues: [{ reason: 'metrics-omitted' }],
      hasUnparsedEntry: false,
    };
  }
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      sources: [],
      issues: [{ reason: 'invalid-metrics' }],
      hasUnparsedEntry: false,
    };
  }
  if (raw.length === 0) {
    return {
      ok: false,
      sources: [],
      issues: [{ reason: 'metrics-omitted' }],
      hasUnparsedEntry: false,
    };
  }
  if (raw.length > MAX_METRICS) {
    return {
      ok: false,
      sources: [],
      issues: [{ reason: 'metrics-limit-exceeded' }],
      hasUnparsedEntry: false,
    };
  }

  const sources: ParsedMetricSource[] = [];
  const issues: MetricIssue[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const parsed = parseMetricEntry(raw[i], i);
    if (parsed.ok) {
      sources.push(parsed.source);
    } else {
      issues.push({ reason: parsed.reason, metricIndex: i });
    }
  }

  return {
    ok: true,
    sources,
    issues,
    hasUnparsedEntry: issues.length > 0,
  };
}

/**
 * Compare explicit autoscaling/v2 HPA metric sources across revisions for
 * matching namespaced HorizontalPodAutoscaler objects and scale targets.
 *
 * Callers must authorize access and bind both snapshots to the intended revisions.
 */
export function compareHpaMetricSourceLoss(input: CompareHpaMetricSourceLossInput): {
  readonly validatorVersion: typeof HPA_METRIC_SOURCE_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly HpaMetricSourceLossObservation[];
} {
  const root = asRecord(input);
  if (!root) throw new Error('invalid HPA metric source loss input');
  validateRevision(root.base);
  validateRevision(root.head);

  const baseSha = input.base.sha;
  const headSha = input.head.sha;
  const baseIndex = indexRevision(input.base.changes);
  const headIndex = indexRevision(input.head.changes);

  const observations: HpaMetricSourceLossObservation[] = [];

  for (const change of headIndex.missingIdentity) {
    observations.push({
      code: 'inconclusive',
      reason: 'missing-identity',
      file: change.file,
      ...(change.line === undefined ? {} : { line: change.line }),
      baseSha,
      headSha,
      evidenceLevel: 'model_inferred',
      explanation: EXPLANATIONS['missing-identity'],
    });
  }

  for (const [key, headEntry] of headIndex.entries) {
    const baseEntry = baseIndex.entries.get(key);
    if (!baseEntry) continue;

    const location = {
      namespace: headEntry.namespace,
      name: headEntry.name,
      file: headEntry.file,
      ...(headEntry.line === undefined ? {} : { line: headEntry.line }),
      baseSha,
      headSha,
      evidenceLevel: 'model_inferred' as const,
    };

    if (baseIndex.duplicates.has(key) || headIndex.duplicates.has(key)) {
      observations.push({
        code: 'inconclusive',
        reason: 'duplicate-object',
        ...location,
        explanation: EXPLANATIONS['duplicate-object'],
      });
      continue;
    }

    if (!baseEntry.target || !headEntry.target) {
      observations.push({
        code: 'inconclusive',
        reason: 'invalid-target',
        ...location,
        explanation: EXPLANATIONS['invalid-target'],
      });
      continue;
    }

    if (!targetsMatch(baseEntry.target, headEntry.target)) {
      observations.push({
        code: 'target-changed',
        ...location,
        explanation: EXPLANATIONS['target-changed'],
      });
      continue;
    }

    const baseMetrics = parseMetricsList(baseEntry.metrics);
    const headMetrics = parseMetricsList(headEntry.metrics);

    if (!baseMetrics.ok || !headMetrics.ok) {
      const seenReasons = new Set<HpaMetricSourceLossReason>();
      for (const issue of [...baseMetrics.issues, ...headMetrics.issues]) {
        if (seenReasons.has(issue.reason)) continue;
        seenReasons.add(issue.reason);
        observations.push({
          code: 'inconclusive',
          reason: issue.reason,
          ...location,
          explanation: EXPLANATIONS[issue.reason],
        });
      }
      continue;
    }

    for (const issue of [...baseMetrics.issues, ...headMetrics.issues]) {
      observations.push({
        code: 'inconclusive',
        reason: issue.reason,
        ...location,
        ...(issue.metricIndex === undefined ? {} : { metricIndex: issue.metricIndex }),
        explanation: EXPLANATIONS[issue.reason],
      });
    }

    if (headMetrics.hasUnparsedEntry) {
      continue;
    }

    const headKeys = new Set(headMetrics.sources.map((s) => s.key));
    const reportedBaseKeys = new Set<string>();
    for (const source of baseMetrics.sources) {
      if (headKeys.has(source.key) || reportedBaseKeys.has(source.key)) continue;
      reportedBaseKeys.add(source.key);
      observations.push({
        code: 'metric-source-removed',
        ...location,
        metricIndex: source.index,
        source: source.identity,
        explanation: EXPLANATIONS['metric-source-removed'],
      });
    }
  }

  observations.sort(
    (a, b) =>
      compareStrings(a.namespace ?? '', b.namespace ?? '') ||
      compareStrings(a.name ?? '', b.name ?? '') ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.reason ?? '', b.reason ?? '') ||
      compareStrings(a.source ? sourceKey(a.source) : '', b.source ? sourceKey(b.source) : '') ||
      (a.metricIndex ?? -1) - (b.metricIndex ?? -1) ||
      compareStrings(a.file, b.file) ||
      (a.line ?? 0) - (b.line ?? 0),
  );

  return {
    validatorVersion: HPA_METRIC_SOURCE_LOSS_VERSION,
    evidenceLevel: 'model_inferred',
    observations,
  };
}
