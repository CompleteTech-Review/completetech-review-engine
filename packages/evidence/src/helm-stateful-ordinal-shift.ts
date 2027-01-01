import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

export type NormalizedOrdinalSetting =
  | { readonly kind: 'value'; readonly value: number }
  | { readonly kind: 'omitted' }
  | { readonly kind: 'unavailable' };

export interface StatefulOrdinalWorkload {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly replicas: NormalizedOrdinalSetting;
  readonly startOrdinal: NormalizedOrdinalSetting;
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);
const workloadKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);
const settingValid = (setting: NormalizedOrdinalSetting, minimum: number): boolean =>
  Boolean(
    setting &&
    (setting.kind === 'omitted' ||
      setting.kind === 'unavailable' ||
      (setting.kind === 'value' &&
        Number.isSafeInteger(setting.value) &&
        setting.value >= minimum)),
  );

/** Compares normalized StatefulSet ordinal ranges from two complete Helm renders. */
export function compareHelmStatefulOrdinalShift(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
  readonly effectiveNamespace: string;
  readonly beforeWorkloads: readonly StatefulOrdinalWorkload[];
  readonly afterWorkloads: readonly StatefulOrdinalWorkload[];
}) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !identifier(input.effectiveNamespace) ||
    !Array.isArray(input.beforeWorkloads) ||
    !Array.isArray(input.afterWorkloads) ||
    input.beforeWorkloads.length > 10000 ||
    input.afterWorkloads.length > 10000 ||
    !Array.isArray(input.before.resources) ||
    !Array.isArray(input.after.resources) ||
    input.before.resources.length > 10000 ||
    input.after.resources.length > 10000 ||
    input.before.chart.name !== input.after.chart.name
  )
    throw new Error('invalid normalized input');

  const before = indexWorkloads(input.before, input.beforeWorkloads, input.effectiveNamespace);
  const after = indexWorkloads(input.after, input.afterWorkloads, input.effectiveNamespace);
  const findings = [];
  const diagnostics = [];

  for (const [identity, prior] of before) {
    const next = after.get(identity);
    if (!next) continue;
    if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
      diagnostics.push({
        code: 'ordinal-comparison-unavailable' as const,
        workload: prior.identity,
        beforeSource: prior.source,
        afterSource: next.source,
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    const priorRange = resolveRange(prior.workload);
    const nextRange = resolveRange(next.workload);
    if (!priorRange || !nextRange) {
      diagnostics.push({
        code: 'ordinal-comparison-unavailable' as const,
        workload: prior.identity,
        beforeSource: prior.source,
        afterSource: next.source,
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    if (priorRange.start === nextRange.start) continue;
    const lost = subtractRange(priorRange, nextRange);
    if (lost.length === 0) continue;
    findings.push({
      code: 'statefulset-ordinal-shift-loss' as const,
      workload: prior.identity,
      beforeSource: prior.source,
      afterSource: next.source,
      lostOrdinals: lost,
      evidenceLevel: 'static_tool' as const,
    });
  }

  return { findings, diagnostics, evidenceCeiling: 'static_tool' as const };
}

function indexWorkloads(
  inventory: HelmRenderInventory,
  workloads: readonly StatefulOrdinalWorkload[],
  effectiveNamespace: string,
) {
  const resources = new Map<string, Resource>();
  const identities = new Set<string>();
  for (const resource of inventory.resources) {
    if (!resource || typeof resource.source?.templatePath !== 'string')
      throw new Error('invalid normalized input');
    const source = sourceKey(resource.source.templatePath, resource.source.documentIndex);
    if (resources.has(source)) throw new Error('invalid normalized input');
    resources.set(source, resource);
    const identity = JSON.stringify([
      resource.apiVersion,
      resource.kind,
      resource.name,
      resource.namespace ?? null,
    ]);
    if (identities.has(identity)) throw new Error('invalid normalized input');
    identities.add(identity);
  }

  const indexed = new Map();
  for (const workload of workloads) {
    if (
      !workload ||
      typeof workload.templatePath !== 'string' ||
      !Number.isSafeInteger(workload.documentIndex) ||
      workload.documentIndex < 0 ||
      !settingValid(workload.replicas, 0) ||
      !settingValid(workload.startOrdinal, 0)
    )
      throw new Error('invalid normalized input');
    const sourceId = sourceKey(workload.templatePath, workload.documentIndex);
    const resource = resources.get(sourceId);
    if (!resource || resource.apiVersion !== 'apps/v1' || resource.kind !== 'StatefulSet')
      throw new Error('invalid normalized input');
    const namespace = resource.namespace ?? effectiveNamespace;
    const identity = workloadKey(namespace, resource.name);
    if (indexed.has(identity)) throw new Error('invalid normalized input');
    indexed.set(identity, {
      workload,
      identity: {
        apiVersion: resource.apiVersion,
        kind: resource.kind,
        name: resource.name,
        namespace,
      },
      source: { templatePath: workload.templatePath, documentIndex: workload.documentIndex },
    });
  }
  return indexed;
}

function resolveRange(
  workload: StatefulOrdinalWorkload,
): { start: bigint; end: bigint } | undefined {
  if (workload.replicas.kind === 'unavailable' || workload.startOrdinal.kind === 'unavailable')
    return undefined;
  const replicas = workload.replicas.kind === 'omitted' ? 1 : workload.replicas.value;
  const start = workload.startOrdinal.kind === 'omitted' ? 0 : workload.startOrdinal.value;
  if (replicas === 0) return { start: BigInt(start), end: BigInt(start) - 1n };
  const end = BigInt(start) + BigInt(replicas) - 1n;
  if (end > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('invalid normalized input');
  return { start: BigInt(start), end };
}

function subtractRange(
  prior: { start: bigint; end: bigint },
  next: { start: bigint; end: bigint },
): { start: number; end: number }[] {
  if (prior.start > prior.end) return [];
  if (next.start > next.end || next.end < prior.start || next.start > prior.end)
    return [{ start: Number(prior.start), end: Number(prior.end) }];
  const intervals: { start: number; end: number }[] = [];
  if (prior.start < next.start)
    intervals.push({ start: Number(prior.start), end: Number(next.start - 1n) });
  if (prior.end > next.end)
    intervals.push({ start: Number(next.end + 1n), end: Number(prior.end) });
  return intervals;
}
