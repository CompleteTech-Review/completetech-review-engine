import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];
type Render = {
  readonly inventory: Inventory;
  readonly templates: readonly { readonly path: string; readonly documents: readonly unknown[] }[];
};

type Identity = {
  readonly apiVersion: string;
  readonly kind: 'StatefulSet';
  readonly name: string;
  readonly namespace?: string;
};

export type HelmStatefulPartitionFinding =
  | {
      readonly code: 'partition-coverage';
      readonly evidenceLevel: 'static_tool';
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: Identity;
      readonly desiredReplicas: number;
      readonly startOrdinal: number;
      readonly partition: number;
      readonly belowPartition: number;
      readonly updateEligible: number;
    }
  | {
      readonly code: 'on-delete-partition-configured';
      readonly evidenceLevel: 'static_tool';
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: Identity;
      readonly partition: number;
    }
  | {
      readonly code: 'no-update-eligible-transition';
      readonly evidenceLevel: 'static_tool';
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: Identity;
      readonly previousEligible: number;
      readonly desiredReplicas: number;
      readonly partition: number;
    };

export interface HelmStatefulPartitionDiagnostic {
  readonly code:
    | 'render-failed'
    | 'render-incomplete'
    | 'inventory-document-mismatch'
    | 'incomplete-statefulset'
    | 'unsafe-ordinal-arithmetic';
  readonly evidenceLevel: 'static_tool';
  readonly templatePath?: string;
  readonly documentIndex?: number;
  readonly resource?: Identity;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (value: Record<string, unknown>, name: string): unknown =>
  Object.prototype.hasOwnProperty.call(value, name) ? value[name] : undefined;
const slot = (path: string, index: number) => JSON.stringify([path, index]);
const workload = (resource: Identity) =>
  JSON.stringify([resource.namespace ?? null, resource.name]);
const natural = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const identity = (item: Resource): Identity => ({
  apiVersion: item.apiVersion,
  kind: 'StatefulSet',
  name: item.name,
  ...(item.namespace === undefined ? {} : { namespace: item.namespace }),
});

function analyze(render: Render): {
  measured: Map<
    string,
    {
      templatePath: string;
      documentIndex: number;
      resource: Identity;
      replicas: number;
      start: number;
      partition: number;
      eligible: number;
      strategy: string;
    }
  >;
  diagnostics: HelmStatefulPartitionDiagnostic[];
} {
  const raw = new Map<string, unknown>();
  for (const template of render.templates) {
    template.documents.forEach((document, index) => raw.set(slot(template.path, index), document));
  }
  const measured = new Map<
    string,
    {
      templatePath: string;
      documentIndex: number;
      resource: Identity;
      replicas: number;
      start: number;
      partition: number;
      eligible: number;
      strategy: string;
    }
  >();
  const diagnostics: HelmStatefulPartitionDiagnostic[] = [];
  if (render.inventory.completeness !== 'complete') {
    return {
      measured,
      diagnostics: [
        {
          code: render.inventory.completeness === 'failed' ? 'render-failed' : 'render-incomplete',
          evidenceLevel: 'static_tool' as const,
        },
      ],
    };
  }
  for (const item of render.inventory.resources) {
    if (item.apiVersion !== 'apps/v1' || item.kind !== 'StatefulSet') continue;
    const resource = identity(item);
    const templatePath = item.path;
    const documentIndex = item.documentIndex;
    const doc = raw.get(slot(templatePath, documentIndex));
    const base = { evidenceLevel: 'static_tool' as const, templatePath, documentIndex, resource };
    if (
      !isRecord(doc) ||
      own(doc, 'apiVersion') !== item.apiVersion ||
      own(doc, 'kind') !== item.kind ||
      !isRecord(own(doc, 'metadata')) ||
      own(own(doc, 'metadata') as Record<string, unknown>, 'name') !== item.name ||
      own(own(doc, 'metadata') as Record<string, unknown>, 'namespace') !== item.namespace
    ) {
      diagnostics.push({ code: 'inventory-document-mismatch', ...base });
      continue;
    }
    const spec = own(doc, 'spec');
    const strategy = isRecord(spec) ? own(spec, 'updateStrategy') : undefined;
    const rolling = isRecord(strategy) ? own(strategy, 'rollingUpdate') : undefined;
    const partition = isRecord(rolling) ? own(rolling, 'partition') : undefined;
    const ordinals = isRecord(spec) ? own(spec, 'ordinals') : undefined;
    const replicas = isRecord(spec) ? own(spec, 'replicas') : undefined;
    const start = isRecord(ordinals) ? own(ordinals, 'start') : undefined;
    const type = isRecord(strategy) ? own(strategy, 'type') : undefined;
    if (
      !natural(replicas) ||
      !natural(start) ||
      !natural(partition) ||
      (type !== 'RollingUpdate' && type !== 'OnDelete')
    ) {
      diagnostics.push({ code: 'incomplete-statefulset', ...base });
      continue;
    }
    if (!Number.isSafeInteger(start + replicas)) {
      diagnostics.push({ code: 'unsafe-ordinal-arithmetic', ...base });
      continue;
    }
    const belowPartition = Math.min(replicas, Math.max(0, partition - start));
    measured.set(workload(resource), {
      ...base,
      replicas,
      start,
      partition,
      eligible: replicas - belowPartition,
      strategy: type,
    });
  }
  return { measured, diagnostics };
}

/** Reviews StatefulSet partition coverage in complete normalized Helm render inventories. */
export function inspectHelmStatefulPartitionCoverage(input: {
  readonly current: Render;
  readonly previous?: Render;
}) {
  if (!input?.current || !Array.isArray(input.current.templates))
    throw new Error('invalid normalized input');
  const current = analyze(input.current);
  const previous = input.previous ? analyze(input.previous) : undefined;
  const findings: HelmStatefulPartitionFinding[] = [];
  for (const [key, item] of current.measured) {
    const base = {
      evidenceLevel: 'static_tool' as const,
      templatePath: item.templatePath,
      documentIndex: item.documentIndex,
      resource: item.resource,
    };
    if (item.strategy === 'OnDelete') {
      findings.push({ code: 'on-delete-partition-configured', ...base, partition: item.partition });
      continue;
    }
    const belowPartition = item.replicas - item.eligible;
    if (item.replicas > 0) {
      findings.push({
        code: 'partition-coverage',
        ...base,
        desiredReplicas: item.replicas,
        startOrdinal: item.start,
        partition: item.partition,
        belowPartition,
        updateEligible: item.eligible,
      });
    }
    const before = previous?.measured.get(key);
    if (
      item.replicas > 0 &&
      item.eligible === 0 &&
      before?.strategy === 'RollingUpdate' &&
      before.eligible > 0
    ) {
      findings.push({
        code: 'no-update-eligible-transition',
        ...base,
        previousEligible: before.eligible,
        desiredReplicas: item.replicas,
        partition: item.partition,
      });
    }
  }
  findings.sort(
    (a, b) =>
      a.templatePath.localeCompare(b.templatePath) ||
      a.documentIndex - b.documentIndex ||
      a.code.localeCompare(b.code),
  );
  const diagnostics = [...current.diagnostics, ...(previous?.diagnostics ?? [])].sort(
    (a, b) =>
      (a.templatePath ?? '').localeCompare(b.templatePath ?? '') ||
      (a.documentIndex ?? -1) - (b.documentIndex ?? -1) ||
      a.code.localeCompare(b.code),
  );
  return { findings, diagnostics, evidenceCeiling: 'static_tool' as const };
}
