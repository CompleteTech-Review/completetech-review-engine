import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];
type WorkloadKind = 'Deployment' | 'DaemonSet' | 'StatefulSet';

export interface HelmPodAffinityTermObservation {
  readonly relation: 'podAffinity' | 'podAntiAffinity';
  readonly requirement: 'required' | 'preferred';
  readonly matchLabelKeys?: readonly string[];
  readonly mismatchLabelKeys?: readonly string[];
}

export interface HelmPodAffinityWorkloadObservation {
  readonly apiVersion: string;
  readonly kind: WorkloadKind;
  readonly name: string;
  readonly namespace?: string;
  readonly templateLabels: Readonly<Record<string, string>>;
  readonly templateLabelsComplete: boolean;
  readonly terms: readonly HelmPodAffinityTermObservation[];
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const resourceKey = (resource: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);
const workloadKinds = new Set<WorkloadKind>(['Deployment', 'DaemonSet', 'StatefulSet']);

function readLabels(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const entries = Object.entries(value);
  if (entries.length > LIMIT) throw new Error('invalid normalized input');
  const result: Record<string, string> = {};
  for (const [key, labelValue] of entries) {
    if (!identifier(key) || typeof labelValue !== 'string' || labelValue.length > 256)
      throw new Error('invalid normalized input');
    result[key] = labelValue;
  }
  return result;
}

function readKeys(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > LIMIT || value.some((key) => !identifier(key)))
    throw new Error('invalid normalized input');
  return [...new Set(value as string[])].sort();
}

/** Reports static observations about explicit pod affinity label key lists in rendered workloads. */
export function inspectHelmPodAffinityLabelKeys(input: {
  readonly inventory: Inventory;
  readonly workloads: readonly HelmPodAffinityWorkloadObservation[];
}) {
  if (
    !input ||
    !input.inventory ||
    !Array.isArray(input.inventory.resources) ||
    input.inventory.resources.length > LIMIT ||
    !Array.isArray(input.workloads) ||
    input.workloads.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const diagnostics: {
    code: 'render-failed' | 'render-incomplete';
    evidenceLevel: 'static_tool';
  }[] = [];
  if (input.inventory.completeness !== 'complete') {
    diagnostics.push({
      code: input.inventory.completeness === 'failed' ? 'render-failed' : 'render-incomplete',
      evidenceLevel: 'static_tool',
    });
    return { findings: [], unassessed: [], diagnostics, evidenceCeiling: 'static_tool' as const };
  }

  const resources = new Map<string, Resource>();
  for (const resource of input.inventory.resources) {
    const id = resourceKey(resource);
    if (resources.has(id)) throw new Error('invalid normalized input');
    resources.set(id, resource);
  }
  const seen = new Set<string>();
  const workloads: readonly HelmPodAffinityWorkloadObservation[] = input.workloads;
  const findings: {
    code: 'template-label-key-absent' | 'incompatible-key-overlap';
    evidenceLevel: 'static_tool';
    apiVersion: string;
    kind: WorkloadKind;
    name: string;
    namespace?: string;
    templatePath: string;
    documentIndex: number;
    relation: 'podAffinity' | 'podAntiAffinity';
    requirement: 'required' | 'preferred';
    termIndex: number;
    key: string;
  }[] = [];
  const unassessed: {
    code: 'render-data-unavailable' | 'template-labels-incomplete';
    evidenceLevel: 'static_tool';
    apiVersion: string;
    kind: WorkloadKind;
    name: string;
    namespace?: string;
    templatePath: string;
    documentIndex: number;
  }[] = [];

  for (const workload of workloads) {
    if (
      !workload ||
      !identifier(workload.apiVersion) ||
      !workloadKinds.has(workload.kind) ||
      !identifier(workload.name) ||
      (workload.namespace !== undefined && !identifier(workload.namespace)) ||
      typeof workload.templateLabelsComplete !== 'boolean' ||
      !Array.isArray(workload.terms) ||
      workload.terms.length > LIMIT
    )
      throw new Error('invalid normalized input');
    const id = resourceKey(workload);
    const resource = resources.get(id);
    if (!resource || !workloadKinds.has(resource.kind as WorkloadKind) || seen.has(id))
      throw new Error('invalid normalized input');
    seen.add(id);
    const labels = readLabels(workload.templateLabels);
    const location = {
      apiVersion: resource.apiVersion,
      kind: resource.kind as WorkloadKind,
      name: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
      templatePath: resource.source.templatePath,
      documentIndex: resource.source.documentIndex,
    };
    if (!workload.templateLabelsComplete) {
      unassessed.push({
        code: 'template-labels-incomplete',
        evidenceLevel: 'static_tool',
        ...location,
      });
      continue;
    }
    workload.terms.forEach((term, termIndex) => {
      if (
        !term ||
        !['podAffinity', 'podAntiAffinity'].includes(term.relation) ||
        !['required', 'preferred'].includes(term.requirement)
      )
        throw new Error('invalid normalized input');
      const match = readKeys(term.matchLabelKeys);
      const mismatch = readKeys(term.mismatchLabelKeys);
      const common = {
        evidenceLevel: 'static_tool' as const,
        ...location,
        relation: term.relation,
        requirement: term.requirement,
        termIndex,
      };
      for (const key of new Set([...match, ...mismatch])) {
        if (!Object.hasOwn(labels, key))
          findings.push({ code: 'template-label-key-absent', ...common, key });
      }
      for (const key of match.filter((candidate) => mismatch.includes(candidate)))
        findings.push({ code: 'incompatible-key-overlap', ...common, key });
    });
  }

  for (const resource of resources.values()) {
    if (workloadKinds.has(resource.kind as WorkloadKind) && !seen.has(resourceKey(resource)))
      unassessed.push({
        code: 'render-data-unavailable',
        evidenceLevel: 'static_tool',
        apiVersion: resource.apiVersion,
        kind: resource.kind as WorkloadKind,
        name: resource.name,
        ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
        templatePath: resource.source.templatePath,
        documentIndex: resource.source.documentIndex,
      });
  }
  return { findings, unassessed, diagnostics, evidenceCeiling: 'static_tool' as const };
}
