import type {
  HelmEnvInventoryAuthority,
  HelmEnvObjectInventoryEntry,
  HelmEnvSource,
  HelmEnvWorkloadRef,
} from './helm-env-references.js';
import type { HelmRenderCompleteness } from './helm-render-inventory.js';

export interface HelmEnvFromShadowSnapshot {
  readonly chart: { readonly name: string; readonly version: string };
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly authority: HelmEnvInventoryAuthority;
  /** False when keys for external ConfigMaps or Secrets are only partly inventoried. */
  readonly externalInventoryComplete: boolean;
  readonly objects: readonly HelmEnvObjectInventoryEntry[];
  readonly workloads: readonly {
    readonly workload: HelmEnvWorkloadRef;
    readonly containers: readonly {
      readonly name: string;
      readonly envFrom: readonly {
        readonly targetKind: 'ConfigMap' | 'Secret';
        readonly targetName: string;
        readonly prefix?: string;
        readonly optional?: boolean;
        readonly origin?: 'render' | 'external' | 'unknown';
      }[];
      readonly explicitEnvNames: readonly string[];
    }[];
  }[];
}
type HelmEnvFromShadowContainer =
  HelmEnvFromShadowSnapshot['workloads'][number]['containers'][number];

export interface HelmEnvFromShadowFinding {
  readonly workload: HelmEnvWorkloadRef;
  readonly container: string;
  readonly key: string;
  readonly before: {
    readonly kind: 'ConfigMap' | 'Secret';
    readonly name: string;
    readonly source: HelmEnvSource;
  };
  readonly after: {
    readonly kind: 'ConfigMap' | 'Secret';
    readonly name: string;
    readonly source: HelmEnvSource;
  };
  readonly evidenceLevel: 'static_tool';
}

export type HelmEnvFromShadowDiagnosticCode =
  | 'render-unavailable'
  | 'non-authoritative-inventory'
  | 'external-inventory-incomplete'
  | 'source-inventory-incomplete';

export interface HelmEnvFromShadowResult {
  readonly findings: readonly HelmEnvFromShadowFinding[];
  readonly diagnostics: readonly {
    readonly code: HelmEnvFromShadowDiagnosticCode;
    readonly evidenceLevel: 'static_tool';
  }[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const envKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.-]{1,253}$/.test(value);
const prefixValid = (value: unknown): value is string =>
  typeof value === 'string' && (value === '' || envKey(value));
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const workloadId = (workload: HelmEnvWorkloadRef) =>
  JSON.stringify([workload.apiVersion, workload.kind, workload.namespace ?? null, workload.name]);
const objectId = (kind: string, namespace: string | undefined, name: string) =>
  JSON.stringify([kind, namespace ?? null, name]);

function validate(snapshot: HelmEnvFromShadowSnapshot) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !snapshot.chart ||
    !identifier(snapshot.chart.name) ||
    !identifier(snapshot.chart.version) ||
    !identifier(snapshot.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(snapshot.completeness) ||
    !['authoritative', 'non-authoritative'].includes(snapshot.authority) ||
    typeof snapshot.externalInventoryComplete !== 'boolean' ||
    !Array.isArray(snapshot.objects) ||
    snapshot.objects.length > LIMIT ||
    !Array.isArray(snapshot.workloads) ||
    snapshot.workloads.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }
  const objects = new Map<string, HelmEnvObjectInventoryEntry>();
  const documents = new Map<string, string>();
  const documentId = (source: HelmEnvSource) =>
    JSON.stringify([source.templatePath, source.documentIndex]);
  const bindDocument = (source: HelmEnvSource, identity: string) => {
    const key = documentId(source);
    const previous = documents.get(key);
    if (previous !== undefined && previous !== identity)
      throw new Error('invalid normalized input');
    documents.set(key, identity);
  };
  let keyCount = 0;
  for (const object of snapshot.objects) {
    if (
      !object ||
      !['ConfigMap', 'Secret'].includes(object.kind) ||
      !identifier(object.name) ||
      (object.namespace !== undefined && !identifier(object.namespace)) ||
      !Array.isArray(object.keys) ||
      !object.source ||
      !pathValid(object.source.templatePath) ||
      !Number.isSafeInteger(object.source.documentIndex) ||
      object.source.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const id = objectId(object.kind, object.namespace, object.name);
    if (objects.has(id)) throw new Error('invalid normalized input');
    bindDocument(
      object.source,
      JSON.stringify(['v1', object.kind, object.namespace ?? null, object.name]),
    );
    const keys = object.keys as readonly unknown[];
    keyCount += keys.length;
    if (keyCount > LIMIT || keys.some((key) => !envKey(key)))
      throw new Error('invalid normalized input');
    objects.set(id, {
      kind: object.kind,
      name: object.name,
      namespace: object.namespace,
      keys: [...new Set(keys as readonly string[])],
      source: { ...object.source },
    });
  }
  const workloads = new Map<string, HelmEnvFromShadowSnapshot['workloads'][number]>();
  let refCount = 0;
  let containerCount = 0;
  for (const item of snapshot.workloads) {
    const w = item?.workload;
    if (
      !w ||
      !identifier(w.apiVersion) ||
      !identifier(w.kind) ||
      !identifier(w.name) ||
      (w.namespace !== undefined && !identifier(w.namespace)) ||
      !Array.isArray(item.containers) ||
      item.containers.length > LIMIT ||
      !w.source ||
      !pathValid(w.source.templatePath) ||
      !Number.isSafeInteger(w.source.documentIndex) ||
      w.source.documentIndex < 0
    ) {
      throw new Error('invalid normalized input');
    }
    const id = workloadId(w);
    if (workloads.has(id)) throw new Error('invalid normalized input');
    bindDocument(w.source, id);
    const containerNames = new Set<string>();
    for (const container of item.containers) {
      containerCount += 1;
      if (
        containerCount > LIMIT ||
        !container ||
        !identifier(container.name) ||
        containerNames.has(container.name) ||
        !Array.isArray(container.envFrom) ||
        !Array.isArray(container.explicitEnvNames) ||
        (container.explicitEnvNames as readonly unknown[]).some((name: unknown) => !envKey(name))
      )
        throw new Error('invalid normalized input');
      const envFrom =
        container.envFrom as HelmEnvFromShadowSnapshot['workloads'][number]['containers'][number]['envFrom'];
      containerNames.add(container.name);
      refCount += envFrom.length;
      if (
        refCount > LIMIT ||
        envFrom.some(
          (
            ref: HelmEnvFromShadowSnapshot['workloads'][number]['containers'][number]['envFrom'][number],
          ) =>
            !ref ||
            !['ConfigMap', 'Secret'].includes(ref.targetKind) ||
            !identifier(ref.targetName) ||
            (ref.prefix !== undefined && !prefixValid(ref.prefix)) ||
            (ref.optional !== undefined && typeof ref.optional !== 'boolean') ||
            (ref.origin !== undefined && !['render', 'external', 'unknown'].includes(ref.origin)),
        )
      )
        throw new Error('invalid normalized input');
    }
    workloads.set(id, {
      workload: { ...w, source: { ...w.source } },
      containers: (item.containers as readonly HelmEnvFromShadowContainer[]).map(
        (c: HelmEnvFromShadowContainer) => ({
          name: c.name,
          envFrom: c.envFrom.map((r) => ({ ...r })),
          explicitEnvNames: [...new Set(c.explicitEnvNames)],
        }),
      ),
    });
  }
  return { objects, workloads };
}

function resolve(
  snapshot: HelmEnvFromShadowSnapshot,
  checked: ReturnType<typeof validate>,
  workload: HelmEnvWorkloadRef,
  container: HelmEnvFromShadowSnapshot['workloads'][number]['containers'][number],
) {
  const winners = new Map<string, HelmEnvObjectInventoryEntry>();
  for (const ref of container.envFrom) {
    if (ref.origin === 'unknown') continue;
    const object = checked.objects.get(
      objectId(ref.targetKind, workload.namespace, ref.targetName),
    );
    if (!object) continue;
    for (const key of object.keys) winners.set(`${ref.prefix ?? ''}${key}`, object);
  }
  for (const name of container.explicitEnvNames) winners.delete(name);
  return winners;
}

/** Finds only proven envFrom source switches across two normalized Helm renders. */
export function compareHelmEnvFromShadowing(input: {
  readonly before: HelmEnvFromShadowSnapshot;
  readonly after: HelmEnvFromShadowSnapshot;
}): HelmEnvFromShadowResult {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  const before = validate(input.before);
  const after = validate(input.after);
  const empty = (codes: HelmEnvFromShadowDiagnosticCode[]): HelmEnvFromShadowResult => ({
    findings: [],
    diagnostics: codes.map((code) => ({ code, evidenceLevel: 'static_tool' })),
    evidenceCeiling: 'static_tool',
  });
  const codes: HelmEnvFromShadowDiagnosticCode[] = [];
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    codes.push('render-unavailable');
  if (input.before.authority !== 'authoritative' || input.after.authority !== 'authoritative')
    codes.push('non-authoritative-inventory');
  if (!input.before.externalInventoryComplete || !input.after.externalInventoryComplete)
    codes.push('external-inventory-incomplete');
  if (codes.length) return empty(codes);
  if (input.before.chart.name !== input.after.chart.name)
    throw new Error('invalid normalized input');

  for (const [checked, snapshot] of [
    [before, input.before],
    [after, input.after],
  ] as const) {
    for (const item of snapshot.workloads)
      for (const container of item.containers) {
        if (
          container.envFrom.some(
            (ref) =>
              !ref.optional &&
              !checked.objects.has(
                objectId(ref.targetKind, item.workload.namespace, ref.targetName),
              ),
          )
        ) {
          return empty(['source-inventory-incomplete']);
        }
      }
  }

  const findings: HelmEnvFromShadowFinding[] = [];
  for (const [id, beforeWorkload] of before.workloads) {
    const afterWorkload = after.workloads.get(id);
    if (!afterWorkload) continue;
    const afterContainers = new Map(
      afterWorkload.containers.map((container) => [container.name, container]),
    );
    for (const beforeContainer of beforeWorkload.containers) {
      const afterContainer = afterContainers.get(beforeContainer.name);
      if (!afterContainer) continue;
      const priorWinners = resolve(input.before, before, beforeWorkload.workload, beforeContainer);
      const currentWinners = resolve(input.after, after, afterWorkload.workload, afterContainer);
      for (const key of [...priorWinners.keys()].sort(compare)) {
        const prior = priorWinners.get(key)!;
        const current = currentWinners.get(key);
        if (
          !current ||
          objectId(prior.kind, beforeWorkload.workload.namespace, prior.name) ===
            objectId(current.kind, afterWorkload.workload.namespace, current.name)
        )
          continue;
        findings.push({
          workload: beforeWorkload.workload,
          container: beforeContainer.name,
          key,
          before: { kind: prior.kind, name: prior.name, source: prior.source },
          after: { kind: current.kind, name: current.name, source: current.source },
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  findings.sort((a, b) =>
    compare(
      JSON.stringify([workloadId(a.workload), a.container, a.key, a.before.name, a.after.name]),
      JSON.stringify([workloadId(b.workload), b.container, b.key, b.before.name, b.after.name]),
    ),
  );
  return { findings, diagnostics: [], evidenceCeiling: 'static_tool' };
}
