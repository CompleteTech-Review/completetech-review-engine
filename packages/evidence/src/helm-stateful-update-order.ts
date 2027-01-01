import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export type HelmPodManagementPolicy = 'OrderedReady' | 'Parallel';

export interface HelmStatefulSetRollingUpdateStrategy {
  readonly partition?: number;
  readonly maxUnavailable?: number | string;
}

export interface HelmStatefulSetUpdateStrategy {
  readonly type?: string;
  readonly rollingUpdate?: HelmStatefulSetRollingUpdateStrategy;
}

export interface HelmStatefulSetOrderSpec {
  readonly podManagementPolicy?: unknown;
  readonly updateStrategy?: HelmStatefulSetUpdateStrategy;
}

export interface HelmStatefulUpdateOrderDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly spec?: HelmStatefulSetOrderSpec;
}

export interface HelmStatefulUpdateOrderTemplate {
  readonly path: string;
  readonly documents: readonly HelmStatefulUpdateOrderDocument[];
}

export interface HelmStatefulUpdateOrderRender {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmStatefulUpdateOrderTemplate[];
}

export interface HelmStatefulUpdateOrderInput {
  readonly before: HelmStatefulUpdateOrderRender;
  readonly after: HelmStatefulUpdateOrderRender;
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

export type HelmStatefulUpdateOrderTransitionCode =
  'pod-management-policy-changed-to-parallel' | 'pod-management-policy-changed-to-ordered-ready';

export interface HelmStatefulUpdateOrderTransition {
  readonly code: HelmStatefulUpdateOrderTransitionCode;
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
  readonly beforePolicy: HelmPodManagementPolicy;
  readonly afterPolicy: HelmPodManagementPolicy;
  readonly defaulted: {
    readonly before: boolean;
    readonly after: boolean;
  };
  readonly scalingOrderImplication: string;
  readonly rollingUpdatePartitionDistinction: string;
  readonly evidenceLevel: 'static_tool';
}

export type HelmStatefulUpdateOrderDiagnostic =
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
      readonly code: 'ambiguous-statefulset-identity';
      readonly side: 'before' | 'after';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly resource: HelmStatefulSetResourceIdentity;
      readonly sources: readonly HelmStatefulSetSource[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unsupported-pod-management-policy';
      readonly side: 'before' | 'after';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly resource: HelmStatefulSetResourceIdentity;
      readonly source: HelmStatefulSetSource;
      readonly value?: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmStatefulUpdateOrderResult {
  readonly transitions: readonly HelmStatefulUpdateOrderTransition[];
  readonly diagnostics: readonly HelmStatefulUpdateOrderDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

interface IndexedStatefulSet {
  readonly resource: HelmStatefulSetResourceIdentity;
  readonly source: HelmStatefulSetSource;
  readonly rawPolicy: unknown;
}

const LIMIT = 10000;
const DEFAULT_POLICY: HelmPodManagementPolicy = 'OrderedReady';

const SCALING_ORDER_IMPLICATIONS: Readonly<Record<HelmPodManagementPolicy, string>> = {
  Parallel:
    'StatefulSet pod creation and termination during scaling no longer wait for each ordinal pod to become Running and Ready (or completely terminated) before launching or terminating the next pod; pods are created and deleted in parallel.',
  OrderedReady:
    'StatefulSet pod creation and termination during scaling now proceed sequentially by ordinal, waiting for each pod to become Running and Ready (or completely terminated) before advancing to the next pod.',
};

const ROLLING_UPDATE_PARTITION_DISTINCTION =
  'spec.podManagementPolicy governs pod creation and deletion ordering during scaling; it is separate from spec.updateStrategy (including rollingUpdate.partition), which controls how template updates roll out across ordinal pods.';

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const own = (obj: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;

const isCompleteness = (value: unknown): value is HelmRenderCompleteness =>
  value === 'complete' || value === 'incomplete' || value === 'failed';

const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isMaxUnavailable = (value: unknown): boolean =>
  isNonNegativeSafeInteger(value) ||
  (typeof value === 'string' && /^(?:[0-9]+|[0-9]+%)$/.test(value));

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareSources = (a: HelmStatefulSetSource, b: HelmStatefulSetSource): number =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const compareIdentity = (
  a: Pick<HelmStatefulSetResourceIdentity, 'namespace' | 'name'>,
  b: Pick<HelmStatefulSetResourceIdentity, 'namespace' | 'name'>,
): number =>
  (a.namespace === undefined ? 0 : 1) - (b.namespace === undefined ? 0 : 1) ||
  compareStrings(a.namespace ?? '', b.namespace ?? '') ||
  compareStrings(a.name, b.name);

const compareDiagnostics = (
  a: HelmStatefulUpdateOrderDiagnostic,
  b: HelmStatefulUpdateOrderDiagnostic,
): number => {
  const byCode = compareStrings(a.code, b.code);
  if (byCode !== 0) return byCode;
  if (
    a.code === 'incomparable-render-context' ||
    a.code === 'render-unavailable' ||
    b.code === 'incomparable-render-context' ||
    b.code === 'render-unavailable'
  ) {
    return 0;
  }
  const byIdentity = compareIdentity(a.resource, b.resource);
  if (byIdentity !== 0) return byIdentity;
  return (a.side === 'before' ? 0 : 1) - (b.side === 'before' ? 0 : 1);
};

const identityKey = (doc: {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}): string => JSON.stringify([doc.apiVersion, doc.kind, doc.name, doc.namespace ?? null]);

function validateUpdateStrategy(strategy: unknown): void {
  if (strategy === undefined) return;
  if (!isPlainObject(strategy)) {
    throw new Error('invalid normalized input');
  }
  const type = own(strategy, 'type');
  if (type !== undefined && !identifier(type)) {
    throw new Error('invalid normalized input');
  }
  const rollingUpdate = own(strategy, 'rollingUpdate');
  if (rollingUpdate !== undefined) {
    if (!isPlainObject(rollingUpdate)) {
      throw new Error('invalid normalized input');
    }
    const partition = own(rollingUpdate, 'partition');
    if (partition !== undefined && !isNonNegativeSafeInteger(partition)) {
      throw new Error('invalid normalized input');
    }
    const maxUnavailable = own(rollingUpdate, 'maxUnavailable');
    if (maxUnavailable !== undefined && !isMaxUnavailable(maxUnavailable)) {
      throw new Error('invalid normalized input');
    }
  }
}

function validateAndCollect(
  render: HelmStatefulUpdateOrderRender,
): Map<string, IndexedStatefulSet[]> {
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
  const seenTemplatePaths = new Set<string>();
  const seenSources = new Set<string>();
  const statefulSets = new Map<string, IndexedStatefulSet[]>();

  for (const template of render.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      seenTemplatePaths.has(template.path) ||
      !Array.isArray(template.documents) ||
      template.documents.length > LIMIT
    ) {
      throw new Error('invalid normalized input');
    }
    seenTemplatePaths.add(template.path);
    documentCount += template.documents.length;
    if (documentCount > LIMIT) {
      throw new Error('invalid normalized input');
    }

    for (const doc of template.documents) {
      if (
        !doc ||
        !isNonNegativeSafeInteger(doc.documentIndex) ||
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

      if (doc.apiVersion !== 'apps/v1' || doc.kind !== 'StatefulSet') {
        continue;
      }

      let rawPolicy: unknown = undefined;
      if (doc.spec !== undefined) {
        if (!isPlainObject(doc.spec)) {
          throw new Error('invalid normalized input');
        }
        validateUpdateStrategy(own(doc.spec, 'updateStrategy'));
        rawPolicy = own(doc.spec, 'podManagementPolicy');
      }

      const key = identityKey(doc);
      const entry: IndexedStatefulSet = {
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: doc.name,
          ...(doc.namespace === undefined ? {} : { namespace: doc.namespace }),
        },
        source: {
          templatePath: template.path,
          documentIndex: doc.documentIndex,
        },
        rawPolicy,
      };
      const existing = statefulSets.get(key);
      if (existing !== undefined) {
        existing.push(entry);
      } else {
        statefulSets.set(key, [entry]);
      }
    }
  }

  return statefulSets;
}

function resolvePodManagementPolicy(
  raw: unknown,
):
  | { readonly ok: true; readonly value: HelmPodManagementPolicy; readonly defaulted: boolean }
  | { readonly ok: false; readonly safeValue?: string } {
  if (raw === undefined) {
    return { ok: true, value: DEFAULT_POLICY, defaulted: true };
  }
  if (raw === 'OrderedReady' || raw === 'Parallel') {
    return { ok: true, value: raw, defaulted: false };
  }
  return identifier(raw) ? { ok: false, safeValue: raw } : { ok: false };
}

/**
 * Compares declared spec.podManagementPolicy on retained apps/v1 StatefulSets across two
 * complete, caller-normalized Helm render inventories. Accounts for the Kubernetes OrderedReady
 * default, explains scaling-order implications, and distinguishes podManagementPolicy from
 * spec.updateStrategy rolling-update partition settings. Does not schedule pods, fetch live
 * cluster state, or assert that an outage occurred.
 */
export function compareHelmStatefulUpdateOrder(
  input: HelmStatefulUpdateOrderInput,
): HelmStatefulUpdateOrderResult {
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

  const beforeMap = validateAndCollect(input.before);
  const afterMap = validateAndCollect(input.after);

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

  const diagnostics: HelmStatefulUpdateOrderDiagnostic[] = [];
  const ambiguousKeys = new Set<string>();

  for (const [side, render, map] of [
    ['before', input.before, beforeMap],
    ['after', input.after, afterMap],
  ] as const) {
    for (const [key, entries] of map) {
      if (entries.length > 1) {
        ambiguousKeys.add(key);
        const sample = entries[0]!;
        diagnostics.push({
          code: 'ambiguous-statefulset-identity',
          side,
          chart: { name: render.chart.name, version: render.chart.version },
          renderRevision: render.renderRevision,
          resource: sample.resource,
          sources: entries.map((entry) => entry.source).sort(compareSources),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  const transitions: HelmStatefulUpdateOrderTransition[] = [];

  for (const [key, beforeEntries] of beforeMap) {
    const afterEntries = afterMap.get(key);
    if (!afterEntries || ambiguousKeys.has(key)) continue;

    const beforeDoc = beforeEntries[0]!;
    const afterDoc = afterEntries[0]!;

    const beforeResolved = resolvePodManagementPolicy(beforeDoc.rawPolicy);
    const afterResolved = resolvePodManagementPolicy(afterDoc.rawPolicy);

    if (!beforeResolved.ok) {
      diagnostics.push({
        code: 'unsupported-pod-management-policy',
        side: 'before',
        chart: { name: input.before.chart.name, version: input.before.chart.version },
        renderRevision: input.before.renderRevision,
        resource: beforeDoc.resource,
        source: beforeDoc.source,
        ...(beforeResolved.safeValue === undefined ? {} : { value: beforeResolved.safeValue }),
        evidenceLevel: 'static_tool',
      });
    }
    if (!afterResolved.ok) {
      diagnostics.push({
        code: 'unsupported-pod-management-policy',
        side: 'after',
        chart: { name: input.after.chart.name, version: input.after.chart.version },
        renderRevision: input.after.renderRevision,
        resource: afterDoc.resource,
        source: afterDoc.source,
        ...(afterResolved.safeValue === undefined ? {} : { value: afterResolved.safeValue }),
        evidenceLevel: 'static_tool',
      });
    }
    if (!beforeResolved.ok || !afterResolved.ok) continue;

    if (beforeResolved.value === afterResolved.value) continue;

    const code: HelmStatefulUpdateOrderTransitionCode =
      afterResolved.value === 'Parallel'
        ? 'pod-management-policy-changed-to-parallel'
        : 'pod-management-policy-changed-to-ordered-ready';

    transitions.push({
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
      beforePolicy: beforeResolved.value,
      afterPolicy: afterResolved.value,
      defaulted: {
        before: beforeResolved.defaulted,
        after: afterResolved.defaulted,
      },
      scalingOrderImplication: SCALING_ORDER_IMPLICATIONS[afterResolved.value],
      rollingUpdatePartitionDistinction: ROLLING_UPDATE_PARTITION_DISTINCTION,
      evidenceLevel: 'static_tool',
    });
  }

  transitions.sort((a, b) => compareIdentity(a.resource, b.resource));
  diagnostics.sort(compareDiagnostics);

  return { transitions, diagnostics, evidenceCeiling: 'static_tool' };
}
