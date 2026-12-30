import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export type HelmRetentionPolicyValue = 'Retain' | 'Delete';
export type HelmRetentionField = 'whenDeleted' | 'whenScaled';
export type HelmClaimTemplateState = 'retained' | 'removed' | 'added';

export interface HelmPersistentVolumeClaimRetentionPolicy {
  readonly whenDeleted?: string;
  readonly whenScaled?: string;
}

export interface HelmVolumeClaimTemplate {
  readonly name: string;
}

export interface HelmStatefulSetDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly persistentVolumeClaimRetentionPolicy?: HelmPersistentVolumeClaimRetentionPolicy;
  readonly volumeClaimTemplates?: readonly HelmVolumeClaimTemplate[];
}

export interface HelmStatefulSetTemplate {
  readonly path: string;
  readonly documents: readonly HelmStatefulSetDocument[];
}

export interface HelmStatefulSetRender {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmStatefulSetTemplate[];
}

export interface HelmStatefulClaimRetentionInput {
  readonly before: HelmStatefulSetRender;
  readonly after: HelmStatefulSetRender;
  readonly renderContext: {
    readonly before: string;
    readonly after: string;
  };
}

export interface HelmStatefulSetSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmStatefulSetResourceIdentity {
  readonly apiVersion: 'apps/v1';
  readonly kind: 'StatefulSet';
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmAssociatedClaimTemplate {
  readonly name: string;
  readonly state: HelmClaimTemplateState;
}

export interface HelmStatefulClaimRetentionTransition {
  readonly code: 'retention-policy-changed-to-delete';
  readonly chart: {
    readonly name: string;
    readonly beforeVersion: string;
    readonly afterVersion: string;
  };
  readonly renderRevision: {
    readonly before: string;
    readonly after: string;
  };
  readonly resource: HelmStatefulSetResourceIdentity;
  readonly source: {
    readonly before: HelmStatefulSetSource;
    readonly after: HelmStatefulSetSource;
  };
  readonly field: HelmRetentionField;
  readonly from: 'Retain';
  readonly to: 'Delete';
  readonly defaulted: {
    readonly before: boolean;
    readonly after: boolean;
  };
  readonly claimTemplates: readonly HelmAssociatedClaimTemplate[];
  readonly evidenceLevel: 'static_tool';
}

export type HelmStatefulClaimRetentionDiagnostic =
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
      readonly resource: HelmStatefulSetResourceIdentity;
      readonly sources: readonly HelmStatefulSetSource[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unknown-retention-policy';
      readonly side: 'before' | 'after';
      readonly chart: HelmChartIdentity;
      readonly resource: HelmStatefulSetResourceIdentity;
      readonly source: HelmStatefulSetSource;
      readonly field: HelmRetentionField;
      readonly value: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmStatefulClaimRetentionResult {
  readonly transitions: readonly HelmStatefulClaimRetentionTransition[];
  readonly diagnostics: readonly HelmStatefulClaimRetentionDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10000;
const RETENTION_FIELDS: readonly HelmRetentionField[] = ['whenDeleted', 'whenScaled'];

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCompleteness = (value: unknown): value is HelmRenderCompleteness =>
  value === 'complete' || value === 'incomplete' || value === 'failed';

const identityKey = (doc: {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}): string => JSON.stringify([doc.apiVersion, doc.kind, doc.name, doc.namespace ?? null]);

const compareSources = (a: HelmStatefulSetSource, b: HelmStatefulSetSource): number =>
  a.templatePath.localeCompare(b.templatePath) || a.documentIndex - b.documentIndex;

interface IndexedStatefulSet {
  readonly resource: HelmStatefulSetResourceIdentity;
  readonly source: HelmStatefulSetSource;
  readonly policy: HelmPersistentVolumeClaimRetentionPolicy | undefined;
  readonly claimTemplateNames: readonly string[];
}

function validateAndIndexRender(render: HelmStatefulSetRender): {
  readonly entries: ReadonlyMap<string, IndexedStatefulSet>;
  readonly duplicates: ReadonlyMap<string, readonly HelmStatefulSetSource[]>;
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
  const duplicateSources = new Map<string, HelmStatefulSetSource[]>();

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

      if (doc.persistentVolumeClaimRetentionPolicy !== undefined) {
        if (!isPlainObject(doc.persistentVolumeClaimRetentionPolicy)) {
          throw new Error('invalid normalized input');
        }
        const { whenDeleted, whenScaled } = doc.persistentVolumeClaimRetentionPolicy;
        if (whenDeleted !== undefined && !identifier(whenDeleted)) {
          throw new Error('invalid normalized input');
        }
        if (whenScaled !== undefined && !identifier(whenScaled)) {
          throw new Error('invalid normalized input');
        }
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

      const source: HelmStatefulSetSource = {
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
        policy: doc.persistentVolumeClaimRetentionPolicy,
        claimTemplateNames,
      });
    }
  }

  return { entries, duplicates: duplicateSources };
}

function resolveRetentionField(
  policy: HelmPersistentVolumeClaimRetentionPolicy | undefined,
  field: HelmRetentionField,
):
  | { readonly ok: true; readonly value: HelmRetentionPolicyValue; readonly defaulted: boolean }
  | { readonly ok: false; readonly rawValue: string } {
  const raw = policy?.[field];
  if (raw === undefined) {
    return { ok: true, value: 'Retain', defaulted: true };
  }
  if (raw === 'Retain' || raw === 'Delete') {
    return { ok: true, value: raw, defaulted: false };
  }
  return { ok: false, rawValue: raw };
}

function associateClaimTemplates(
  beforeNames: readonly string[],
  afterNames: readonly string[],
): readonly HelmAssociatedClaimTemplate[] {
  const beforeSet = new Set(beforeNames);
  const afterSet = new Set(afterNames);
  const allNames = Array.from(new Set([...beforeNames, ...afterNames])).sort((a, b) =>
    a.localeCompare(b),
  );
  return allNames.map((name) => {
    const inBefore = beforeSet.has(name);
    const inAfter = afterSet.has(name);
    const state: HelmClaimTemplateState =
      inBefore && inAfter ? 'retained' : inBefore ? 'removed' : 'added';
    return { name, state };
  });
}

/**
 * Compares persistentVolumeClaimRetentionPolicy on retained apps/v1 StatefulSets
 * across two caller-normalized Helm renders. Does not inspect live clusters,
 * assert actual volume loss, execute upgrades, or make cluster policy decisions.
 */
export function compareHelmStatefulClaimRetention(
  input: HelmStatefulClaimRetentionInput,
): HelmStatefulClaimRetentionResult {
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
    return {
      transitions: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      transitions: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          completeness: {
            before: input.before.completeness,
            after: input.after.completeness,
          },
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  }

  const ambiguityDiagnostics: HelmStatefulClaimRetentionDiagnostic[] = [];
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
    return {
      transitions: [],
      diagnostics: ambiguityDiagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  const transitions: HelmStatefulClaimRetentionTransition[] = [];
  const diagnostics: HelmStatefulClaimRetentionDiagnostic[] = [];
  const retainedKeys = Array.from(beforeIndex.entries.keys())
    .filter((key) => afterIndex.entries.has(key))
    .sort((a, b) => a.localeCompare(b));

  for (const key of retainedKeys) {
    const beforeDoc = beforeIndex.entries.get(key)!;
    const afterDoc = afterIndex.entries.get(key)!;
    const claimTemplates = associateClaimTemplates(
      beforeDoc.claimTemplateNames,
      afterDoc.claimTemplateNames,
    );

    for (const field of RETENTION_FIELDS) {
      const beforeResolved = resolveRetentionField(beforeDoc.policy, field);
      const afterResolved = resolveRetentionField(afterDoc.policy, field);

      if (!beforeResolved.ok) {
        diagnostics.push({
          code: 'unknown-retention-policy',
          side: 'before',
          chart: { name: input.before.chart.name, version: input.before.chart.version },
          resource: beforeDoc.resource,
          source: beforeDoc.source,
          field,
          value: beforeResolved.rawValue,
          evidenceLevel: 'static_tool',
        });
      }
      if (!afterResolved.ok) {
        diagnostics.push({
          code: 'unknown-retention-policy',
          side: 'after',
          chart: { name: input.after.chart.name, version: input.after.chart.version },
          resource: afterDoc.resource,
          source: afterDoc.source,
          field,
          value: afterResolved.rawValue,
          evidenceLevel: 'static_tool',
        });
      }

      if (
        beforeResolved.ok &&
        afterResolved.ok &&
        beforeResolved.value === 'Retain' &&
        afterResolved.value === 'Delete'
      ) {
        transitions.push({
          code: 'retention-policy-changed-to-delete',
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
          field,
          from: 'Retain',
          to: 'Delete',
          defaulted: {
            before: beforeResolved.defaulted,
            after: afterResolved.defaulted,
          },
          claimTemplates,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  return { transitions, diagnostics, evidenceCeiling: 'static_tool' };
}
