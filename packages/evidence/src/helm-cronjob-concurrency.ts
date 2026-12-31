import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export type HelmCronJobConcurrencyPolicy = 'Allow' | 'Forbid' | 'Replace';

export interface HelmCronJobSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmCronJobDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly spec?: {
    readonly concurrencyPolicy?: unknown;
  };
}

export interface HelmCronJobTemplateInventory {
  readonly path: string;
  readonly documents: readonly HelmCronJobDocument[];
}

export interface HelmCronJobRenderRevision {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmCronJobTemplateInventory[];
}

export type HelmCronJobConcurrencyChangeCode =
  | 'concurrency-policy-changed-to-allow'
  | 'concurrency-policy-restricted-from-allow'
  | 'concurrency-policy-changed-between-forbid-and-replace';

export interface HelmCronJobConcurrencyChange {
  readonly code: HelmCronJobConcurrencyChangeCode;
  readonly apiVersion: 'batch/v1';
  readonly kind: 'CronJob';
  readonly name: string;
  readonly namespace?: string;
  readonly beforePolicy: HelmCronJobConcurrencyPolicy;
  readonly afterPolicy: HelmCronJobConcurrencyPolicy;
  readonly beforeDefaulted: boolean;
  readonly afterDefaulted: boolean;
  readonly beforeSource: HelmCronJobSource;
  readonly afterSource: HelmCronJobSource;
  readonly evidenceLevel: 'static_tool';
}

export type HelmCronJobConcurrencyDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'ambiguous-cronjob-identity';
      readonly revision: 'before' | 'after';
      readonly apiVersion: 'batch/v1';
      readonly kind: 'CronJob';
      readonly name: string;
      readonly namespace?: string;
      readonly locations: readonly HelmCronJobSource[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unknown-concurrency-policy';
      readonly revision: 'before' | 'after';
      readonly apiVersion: 'batch/v1';
      readonly kind: 'CronJob';
      readonly name: string;
      readonly namespace?: string;
      readonly source: HelmCronJobSource;
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmCronJobConcurrencyResult {
  readonly changes: readonly HelmCronJobConcurrencyChange[];
  readonly diagnostics: readonly HelmCronJobConcurrencyDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

interface ParsedCronJob {
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmCronJobSource;
  readonly rawPolicy: unknown;
}

const LIMIT = 10000;
const DEFAULT_POLICY: HelmCronJobConcurrencyPolicy = 'Allow';
const KNOWN_POLICIES = new Set<string>(['Allow', 'Forbid', 'Replace']);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const compareLocations = (a: HelmCronJobSource, b: HelmCronJobSource): number =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const compareIdentity = (
  a: { readonly namespace?: string; readonly name: string },
  b: { readonly namespace?: string; readonly name: string },
): number =>
  (a.namespace === undefined ? 0 : 1) - (b.namespace === undefined ? 0 : 1) ||
  compareStrings(a.namespace ?? '', b.namespace ?? '') ||
  compareStrings(a.name, b.name);

const compareDiagnostics = (
  a: HelmCronJobConcurrencyDiagnostic,
  b: HelmCronJobConcurrencyDiagnostic,
): number => {
  const byCode = compareStrings(a.code, b.code);
  if (byCode !== 0) return byCode;
  if (a.code === 'render-unavailable' || b.code === 'render-unavailable') return 0;
  const byId = compareIdentity(a, b);
  if (byId !== 0) return byId;
  return (a.revision === 'before' ? 0 : 1) - (b.revision === 'before' ? 0 : 1);
};

const identityKey = (resource: { readonly namespace?: string; readonly name: string }) =>
  JSON.stringify([resource.namespace ?? null, resource.name]);

const isKnownPolicy = (value: unknown): value is HelmCronJobConcurrencyPolicy =>
  typeof value === 'string' && KNOWN_POLICIES.has(value);

function validateAndCollect(revision: HelmCronJobRenderRevision): Map<string, ParsedCronJob[]> {
  if (
    !revision ||
    !revision.chart ||
    !identifier(revision.chart.name) ||
    !identifier(revision.chart.version) ||
    !identifier(revision.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(revision.completeness) ||
    !Array.isArray(revision.templates) ||
    revision.templates.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  let documentCount = 0;
  const seenSources = new Set<string>();
  const cronJobs = new Map<string, ParsedCronJob[]>();

  for (const template of revision.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents)) {
      throw new Error('invalid normalized input');
    }
    documentCount += template.documents.length;
    if (documentCount > LIMIT) throw new Error('invalid normalized input');

    for (const document of template.documents) {
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !identifier(document.apiVersion) ||
        !identifier(document.kind) ||
        !identifier(document.name) ||
        (document.namespace !== undefined && !identifier(document.namespace))
      ) {
        throw new Error('invalid normalized input');
      }

      const sourceKey = JSON.stringify([template.path, document.documentIndex]);
      if (seenSources.has(sourceKey)) throw new Error('invalid normalized input');
      seenSources.add(sourceKey);

      if (document.apiVersion !== 'batch/v1' || document.kind !== 'CronJob') continue;
      if (document.spec !== undefined && !isPlainObject(document.spec)) {
        throw new Error('invalid normalized input');
      }

      const key = identityKey(document);
      const entry: ParsedCronJob = {
        name: document.name,
        ...(document.namespace === undefined ? {} : { namespace: document.namespace }),
        source: { templatePath: template.path, documentIndex: document.documentIndex },
        rawPolicy: document.spec?.concurrencyPolicy,
      };
      const existing = cronJobs.get(key);
      if (existing) {
        existing.push(entry);
      } else {
        cronJobs.set(key, [entry]);
      }
    }
  }

  return cronJobs;
}

/**
 * Compares declared `spec.concurrencyPolicy` on retained `batch/v1` CronJobs across two
 * caller-normalized Helm render revisions. Does not simulate schedules, execute workloads,
 * or claim actual concurrent job execution.
 */
export function compareHelmCronJobConcurrency(input: {
  readonly before: HelmCronJobRenderRevision;
  readonly after: HelmCronJobRenderRevision;
}): HelmCronJobConcurrencyResult {
  if (!input || !input.before || !input.after) {
    throw new Error('invalid normalized input');
  }

  const beforeCronJobs = validateAndCollect(input.before);
  const afterCronJobs = validateAndCollect(input.after);

  if (input.before.chart.name !== input.after.chart.name) {
    throw new Error('invalid normalized input');
  }

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      changes: [],
      diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  const diagnostics: HelmCronJobConcurrencyDiagnostic[] = [];
  const ambiguousKeys = new Set<string>();

  for (const [revName, map] of [
    ['before', beforeCronJobs],
    ['after', afterCronJobs],
  ] as const) {
    for (const [key, entries] of map) {
      if (entries.length > 1) {
        ambiguousKeys.add(key);
        const sample = entries[0]!;
        diagnostics.push({
          code: 'ambiguous-cronjob-identity',
          revision: revName,
          apiVersion: 'batch/v1',
          kind: 'CronJob',
          name: sample.name,
          ...(sample.namespace === undefined ? {} : { namespace: sample.namespace }),
          locations: entries.map((e) => e.source).sort(compareLocations),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  const changes: HelmCronJobConcurrencyChange[] = [];

  for (const [key, beforeEntries] of beforeCronJobs) {
    const afterEntries = afterCronJobs.get(key);
    if (!afterEntries || ambiguousKeys.has(key)) continue;

    const before = beforeEntries[0]!;
    const after = afterEntries[0]!;

    const beforeValid = before.rawPolicy === undefined || isKnownPolicy(before.rawPolicy);
    const afterValid = after.rawPolicy === undefined || isKnownPolicy(after.rawPolicy);

    if (!beforeValid) {
      diagnostics.push({
        code: 'unknown-concurrency-policy',
        revision: 'before',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: before.name,
        ...(before.namespace === undefined ? {} : { namespace: before.namespace }),
        source: before.source,
        evidenceLevel: 'static_tool',
      });
    }
    if (!afterValid) {
      diagnostics.push({
        code: 'unknown-concurrency-policy',
        revision: 'after',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: after.name,
        ...(after.namespace === undefined ? {} : { namespace: after.namespace }),
        source: after.source,
        evidenceLevel: 'static_tool',
      });
    }
    if (!beforeValid || !afterValid) continue;

    const beforePolicy: HelmCronJobConcurrencyPolicy =
      before.rawPolicy === undefined
        ? DEFAULT_POLICY
        : (before.rawPolicy as HelmCronJobConcurrencyPolicy);
    const afterPolicy: HelmCronJobConcurrencyPolicy =
      after.rawPolicy === undefined
        ? DEFAULT_POLICY
        : (after.rawPolicy as HelmCronJobConcurrencyPolicy);

    if (beforePolicy === afterPolicy) continue;

    const code: HelmCronJobConcurrencyChangeCode =
      afterPolicy === 'Allow'
        ? 'concurrency-policy-changed-to-allow'
        : beforePolicy === 'Allow'
          ? 'concurrency-policy-restricted-from-allow'
          : 'concurrency-policy-changed-between-forbid-and-replace';

    changes.push({
      code,
      apiVersion: 'batch/v1',
      kind: 'CronJob',
      name: before.name,
      ...(before.namespace === undefined ? {} : { namespace: before.namespace }),
      beforePolicy,
      afterPolicy,
      beforeDefaulted: before.rawPolicy === undefined,
      afterDefaulted: after.rawPolicy === undefined,
      beforeSource: before.source,
      afterSource: after.source,
      evidenceLevel: 'static_tool',
    });
  }

  changes.sort(compareIdentity);
  diagnostics.sort(compareDiagnostics);

  return { changes, diagnostics, evidenceCeiling: 'static_tool' };
}
