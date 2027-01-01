import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_STATEFUL_CLAIM_NAMING_CONVENTION = '{template}-{workload}-{ordinal}' as const;

export type HelmStatefulClaimTemplateState = 'retained' | 'removed' | 'added';

export interface HelmOrdinalVolumeClaimTemplate {
  readonly name: string;
}

export interface HelmStatefulOrdinalDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly replicas?: number;
  readonly startOrdinal?: number;
  readonly volumeClaimTemplates?: readonly HelmOrdinalVolumeClaimTemplate[];
}

export interface HelmStatefulOrdinalTemplate {
  readonly path: string;
  readonly documents: readonly HelmStatefulOrdinalDocument[];
}

export interface HelmStatefulOrdinalRender {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmStatefulOrdinalTemplate[];
}

export interface HelmStatefulOrdinalClaimReuseInput {
  readonly before: HelmStatefulOrdinalRender;
  readonly after: HelmStatefulOrdinalRender;
  readonly renderContext: {
    readonly before: string;
    readonly after: string;
  };
}

export interface HelmStatefulOrdinalSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmStatefulOrdinalResourceIdentity {
  readonly apiVersion: 'apps/v1';
  readonly kind: 'StatefulSet';
  readonly name: string;
  readonly namespace?: string;
}

/** Half-open ordinal interval [start, endExclusive) with endExclusive > start. */
export interface HelmOrdinalInterval {
  readonly start: number;
  readonly endExclusive: number;
  readonly count: number;
}

export interface HelmStatefulClaimIntervalRecord {
  readonly code: 'claim-interval-reused' | 'claim-interval-retired' | 'claim-interval-introduced';
  readonly chart: {
    readonly name: string;
    readonly beforeVersion: string;
    readonly afterVersion: string;
  };
  readonly renderRevision: {
    readonly before: string;
    readonly after: string;
  };
  readonly resource: HelmStatefulOrdinalResourceIdentity;
  readonly source: {
    readonly before: HelmStatefulOrdinalSource;
    readonly after: HelmStatefulOrdinalSource;
  };
  readonly templateName: string;
  readonly templateState: HelmStatefulClaimTemplateState;
  readonly namingConvention: typeof HELM_STATEFUL_CLAIM_NAMING_CONVENTION;
  readonly claimNamePattern: string;
  readonly interval: HelmOrdinalInterval;
  readonly firstClaimName: string;
  readonly lastClaimName: string;
  readonly defaulted: {
    readonly before: {
      readonly start: boolean;
      readonly replicas: boolean;
    };
    readonly after: {
      readonly start: boolean;
      readonly replicas: boolean;
    };
  };
  readonly evidenceLevel: 'static_tool';
}

export type HelmStatefulOrdinalClaimReuseDiagnostic =
  | {
      readonly code: 'incomparable-render-context';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'render-unavailable';
      readonly completeness: {
        readonly before: HelmRenderCompleteness;
        readonly after: HelmRenderCompleteness;
      };
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'ambiguous-render';
      readonly side: 'before' | 'after';
      readonly resource: HelmStatefulOrdinalResourceIdentity;
      readonly sources: readonly HelmStatefulOrdinalSource[];
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmStatefulOrdinalClaimReuseResult {
  readonly namingConvention: typeof HELM_STATEFUL_CLAIM_NAMING_CONVENTION;
  readonly reused: readonly HelmStatefulClaimIntervalRecord[];
  readonly retired: readonly HelmStatefulClaimIntervalRecord[];
  readonly introduced: readonly HelmStatefulClaimIntervalRecord[];
  readonly diagnostics: readonly HelmStatefulOrdinalClaimReuseDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10000;

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const isCompleteness = (value: unknown): value is HelmRenderCompleteness =>
  value === 'complete' || value === 'incomplete' || value === 'failed';

const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const identityKey = (doc: {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}): string => JSON.stringify([doc.apiVersion, doc.kind, doc.name, doc.namespace ?? null]);

const compareSources = (a: HelmStatefulOrdinalSource, b: HelmStatefulOrdinalSource): number =>
  a.templatePath.localeCompare(b.templatePath) || a.documentIndex - b.documentIndex;

interface IndexedStatefulSet {
  readonly resource: HelmStatefulOrdinalResourceIdentity;
  readonly source: HelmStatefulOrdinalSource;
  readonly interval: HelmOrdinalInterval | null;
  readonly defaulted: {
    readonly start: boolean;
    readonly replicas: boolean;
  };
  readonly claimTemplateNames: readonly string[];
}

function makeInterval(start: number, endExclusive: number): HelmOrdinalInterval | null {
  if (endExclusive <= start) {
    return null;
  }
  return {
    start,
    endExclusive,
    count: endExclusive - start,
  };
}

function intersectIntervals(
  a: HelmOrdinalInterval | null,
  b: HelmOrdinalInterval | null,
): HelmOrdinalInterval | null {
  if (a === null || b === null) {
    return null;
  }
  const start = Math.max(a.start, b.start);
  const endExclusive = Math.min(a.endExclusive, b.endExclusive);
  return makeInterval(start, endExclusive);
}

/** Computes the set difference a \ b as zero, one, or two disjoint half-open intervals. */
function subtractInterval(
  a: HelmOrdinalInterval | null,
  b: HelmOrdinalInterval | null,
): readonly HelmOrdinalInterval[] {
  if (a === null) {
    return [];
  }
  if (b === null) {
    return [a];
  }
  const overlap = intersectIntervals(a, b);
  if (overlap === null) {
    return [a];
  }
  const out: HelmOrdinalInterval[] = [];
  const left = makeInterval(a.start, overlap.start);
  if (left !== null) {
    out.push(left);
  }
  const right = makeInterval(overlap.endExclusive, a.endExclusive);
  if (right !== null) {
    out.push(right);
  }
  return out;
}

function formatClaimName(templateName: string, workloadName: string, ordinal: number): string {
  return `${templateName}-${workloadName}-${ordinal}`;
}

function formatClaimPattern(templateName: string, workloadName: string): string {
  return `${templateName}-${workloadName}-<ordinal>`;
}

function validateAndIndexRender(render: HelmStatefulOrdinalRender): {
  readonly entries: ReadonlyMap<string, IndexedStatefulSet>;
  readonly duplicates: ReadonlyMap<string, readonly HelmStatefulOrdinalSource[]>;
} {
  if (
    !render ||
    !render.chart ||
    !identifier(render.chart.name) ||
    !identifier(render.chart.version) ||
    !identifier(render.renderRevision) ||
    !isCompleteness(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  let documentCount = 0;
  const seenSources = new Set<string>();
  const entries = new Map<string, IndexedStatefulSet>();
  const duplicateSources = new Map<string, HelmStatefulOrdinalSource[]>();

  for (const template of render.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      !Array.isArray(template.documents) ||
      template.documents.length > LIMIT
    ) {
      throw new Error('invalid normalized input');
    }
    documentCount += template.documents.length;
    if (documentCount > LIMIT) {
      throw new Error('invalid normalized input');
    }

    for (const doc of template.documents) {
      if (
        !doc ||
        !Number.isSafeInteger(doc.documentIndex) ||
        doc.documentIndex < 0 ||
        !identifier(doc.apiVersion) ||
        !identifier(doc.kind) ||
        !identifier(doc.name) ||
        (doc.namespace !== undefined && !identifier(doc.namespace))
      ) {
        throw new Error('invalid normalized input');
      }

      const sourceKey = JSON.stringify([template.path, doc.documentIndex]);
      if (seenSources.has(sourceKey)) {
        throw new Error('invalid normalized input');
      }
      seenSources.add(sourceKey);

      if (doc.replicas !== undefined && !isNonNegativeSafeInteger(doc.replicas)) {
        throw new Error('invalid normalized input');
      }
      if (doc.startOrdinal !== undefined && !isNonNegativeSafeInteger(doc.startOrdinal)) {
        throw new Error('invalid normalized input');
      }

      const start = doc.startOrdinal ?? 0;
      const replicas = doc.replicas ?? 1;
      const endExclusive = start + replicas;
      if (!Number.isSafeInteger(endExclusive)) {
        throw new Error('invalid normalized input');
      }

      const claimTemplateNames: string[] = [];
      if (doc.volumeClaimTemplates !== undefined) {
        if (!Array.isArray(doc.volumeClaimTemplates) || doc.volumeClaimTemplates.length > LIMIT) {
          throw new Error('invalid normalized input');
        }
        const seenTemplates = new Set<string>();
        for (const claimTemplate of doc.volumeClaimTemplates) {
          if (!claimTemplate || !identifier(claimTemplate.name)) {
            throw new Error('invalid normalized input');
          }
          if (seenTemplates.has(claimTemplate.name)) {
            throw new Error('invalid normalized input');
          }
          seenTemplates.add(claimTemplate.name);
          claimTemplateNames.push(claimTemplate.name);
        }
      }

      if (doc.apiVersion !== 'apps/v1' || doc.kind !== 'StatefulSet') {
        continue;
      }

      const source: HelmStatefulOrdinalSource = {
        templatePath: template.path,
        documentIndex: doc.documentIndex,
      };
      const key = identityKey(doc);
      const existing = entries.get(key);
      if (existing !== undefined) {
        const list = duplicateSources.get(key) ?? [existing.source];
        list.push(source);
        duplicateSources.set(key, list);
        continue;
      }

      claimTemplateNames.sort((a, b) => a.localeCompare(b));
      entries.set(key, {
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: doc.name,
          ...(doc.namespace === undefined ? {} : { namespace: doc.namespace }),
        },
        source,
        interval: makeInterval(start, endExclusive),
        defaulted: {
          start: doc.startOrdinal === undefined,
          replicas: doc.replicas === undefined,
        },
        claimTemplateNames,
      });
    }
  }

  return { entries, duplicates: duplicateSources };
}

function emptyResult(
  diagnostics: readonly HelmStatefulOrdinalClaimReuseDiagnostic[],
): HelmStatefulOrdinalClaimReuseResult {
  return {
    namingConvention: HELM_STATEFUL_CLAIM_NAMING_CONVENTION,
    reused: [],
    retired: [],
    introduced: [],
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}

/**
 * Computes reused, retired, and newly introduced persistent claim ordinal intervals
 * across simultaneous StatefulSet start ordinal and replica count changes in two
 * caller-normalized Helm renders. Does not expand replicas, evaluate retention
 * policies, inspect live clusters, assert actual deletion or data loss, or execute
 * upgrades.
 */
export function compareHelmStatefulOrdinalClaimReuse(
  input: HelmStatefulOrdinalClaimReuseInput,
): HelmStatefulOrdinalClaimReuseResult {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !input.renderContext ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after)
  ) {
    throw new Error('invalid normalized input');
  }

  const beforeIndex = validateAndIndexRender(input.before);
  const afterIndex = validateAndIndexRender(input.after);

  if (input.before.chart.name !== input.after.chart.name) {
    throw new Error('invalid normalized input');
  }

  if (input.renderContext.before !== input.renderContext.after) {
    return emptyResult([{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }]);
  }

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return emptyResult([
      {
        code: 'render-unavailable',
        completeness: {
          before: input.before.completeness,
          after: input.after.completeness,
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  }

  const ambiguityDiagnostics: HelmStatefulOrdinalClaimReuseDiagnostic[] = [];
  for (const [side, indexed] of [
    ['before', beforeIndex],
    ['after', afterIndex],
  ] as const) {
    const keys = Array.from(indexed.duplicates.keys()).sort((a, b) => a.localeCompare(b));
    for (const key of keys) {
      const entry = indexed.entries.get(key)!;
      const sources = [...indexed.duplicates.get(key)!].sort(compareSources);
      ambiguityDiagnostics.push({
        code: 'ambiguous-render',
        side,
        resource: entry.resource,
        sources,
        evidenceLevel: 'static_tool',
      });
    }
  }

  if (ambiguityDiagnostics.length > 0) {
    return emptyResult(ambiguityDiagnostics);
  }

  const reused: HelmStatefulClaimIntervalRecord[] = [];
  const retired: HelmStatefulClaimIntervalRecord[] = [];
  const introduced: HelmStatefulClaimIntervalRecord[] = [];

  const retainedKeys = Array.from(beforeIndex.entries.keys())
    .filter((key) => afterIndex.entries.has(key))
    .sort((a, b) => a.localeCompare(b));

  for (const key of retainedKeys) {
    const beforeDoc = beforeIndex.entries.get(key)!;
    const afterDoc = afterIndex.entries.get(key)!;
    const beforeSet = new Set(beforeDoc.claimTemplateNames);
    const afterSet = new Set(afterDoc.claimTemplateNames);
    const allTemplates = Array.from(
      new Set([...beforeDoc.claimTemplateNames, ...afterDoc.claimTemplateNames]),
    ).sort((a, b) => a.localeCompare(b));

    const buildRecord = (
      code: HelmStatefulClaimIntervalRecord['code'],
      templateName: string,
      templateState: HelmStatefulClaimTemplateState,
      interval: HelmOrdinalInterval,
    ): HelmStatefulClaimIntervalRecord => ({
      code,
      chart: {
        name: input.before.chart.name,
        beforeVersion: input.before.chart.version,
        afterVersion: input.after.chart.version,
      },
      renderRevision: {
        before: input.before.renderRevision,
        after: input.after.renderRevision,
      },
      resource: afterDoc.resource,
      source: {
        before: beforeDoc.source,
        after: afterDoc.source,
      },
      templateName,
      templateState,
      namingConvention: HELM_STATEFUL_CLAIM_NAMING_CONVENTION,
      claimNamePattern: formatClaimPattern(templateName, afterDoc.resource.name),
      interval,
      firstClaimName: formatClaimName(templateName, afterDoc.resource.name, interval.start),
      lastClaimName: formatClaimName(
        templateName,
        afterDoc.resource.name,
        interval.endExclusive - 1,
      ),
      defaulted: {
        before: beforeDoc.defaulted,
        after: afterDoc.defaulted,
      },
      evidenceLevel: 'static_tool',
    });

    const overlap = intersectIntervals(beforeDoc.interval, afterDoc.interval);
    const retiredIntervals = subtractInterval(beforeDoc.interval, afterDoc.interval);
    const introducedIntervals = subtractInterval(afterDoc.interval, beforeDoc.interval);

    for (const templateName of allTemplates) {
      const inBefore = beforeSet.has(templateName);
      const inAfter = afterSet.has(templateName);

      if (inBefore && inAfter) {
        if (overlap !== null) {
          reused.push(buildRecord('claim-interval-reused', templateName, 'retained', overlap));
        }
        for (const interval of retiredIntervals) {
          retired.push(buildRecord('claim-interval-retired', templateName, 'retained', interval));
        }
        for (const interval of introducedIntervals) {
          introduced.push(
            buildRecord('claim-interval-introduced', templateName, 'retained', interval),
          );
        }
      } else if (inBefore && beforeDoc.interval !== null) {
        retired.push(
          buildRecord('claim-interval-retired', templateName, 'removed', beforeDoc.interval),
        );
      } else if (inAfter && afterDoc.interval !== null) {
        introduced.push(
          buildRecord('claim-interval-introduced', templateName, 'added', afterDoc.interval),
        );
      }
    }
  }

  return {
    namingConvention: HELM_STATEFUL_CLAIM_NAMING_CONVENTION,
    reused,
    retired,
    introduced,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}
