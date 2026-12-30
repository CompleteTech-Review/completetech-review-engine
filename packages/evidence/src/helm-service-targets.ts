import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Chart = HelmRenderInventory['chart'];
type Coordinates = {
  readonly chart: Chart;
  readonly renderRevision: string;
  readonly namespace: string;
  readonly templatePath: string;
  readonly documentIndex: number;
};
type NormalizedService = Coordinates & {
  readonly name: string;
  readonly selector?: Readonly<Record<string, string>>;
};
type NormalizedTemplate = Coordinates & {
  readonly name: string;
  readonly workloadKind: string;
  readonly labels: Readonly<Record<string, string>>;
};
type Snapshot = {
  readonly inventory: HelmRenderInventory;
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly services: readonly NormalizedService[];
  readonly templates: readonly NormalizedTemplate[];
};

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const objectLabelsValid = (value: unknown): value is Readonly<Record<string, string>> =>
  Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).length <= 256 &&
    Object.entries(value).every(
      ([key, label]) => identifier(key) && typeof label === 'string' && label.length <= 256,
    ),
  );
const coordinateKey = (path: string, index: number) => JSON.stringify([path, index]);
const serviceKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);
const selectorMatches = (
  selector: Readonly<Record<string, string>>,
  labels: Readonly<Record<string, string>>,
) => Object.entries(selector).every(([key, value]) => labels[key] === value);
const supportedKinds = new Set([
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'ReplicaSet',
  'Job',
  'CronJob',
]);

function validateSnapshot(snapshot: Snapshot): {
  services: Map<string, NormalizedService>;
  uncertain: boolean;
} {
  if (
    !snapshot ||
    !snapshot.inventory ||
    !['complete', 'incomplete', 'failed'].includes(snapshot.completeness) ||
    snapshot.inventory.completeness !== snapshot.completeness ||
    !Array.isArray(snapshot.services) ||
    !Array.isArray(snapshot.templates) ||
    snapshot.services.length > LIMIT ||
    snapshot.templates.length > LIMIT ||
    !Array.isArray(snapshot.inventory.resources) ||
    snapshot.inventory.resources.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const resources = new Map<string, (typeof snapshot.inventory.resources)[number]>();
  for (const resource of snapshot.inventory.resources) {
    const key = coordinateKey(resource.source.templatePath, resource.documentIndex);
    if (resources.has(key)) throw new Error('invalid normalized input');
    resources.set(key, resource);
  }
  const services = new Map<string, NormalizedService>();
  for (const service of snapshot.services) {
    if (
      !service ||
      !service.chart ||
      service.chart.name !== snapshot.inventory.chart.name ||
      service.chart.version !== snapshot.inventory.chart.version ||
      service.renderRevision !== snapshot.inventory.renderRevision ||
      !identifier(service.namespace) ||
      !identifier(service.name) ||
      !pathValid(service.templatePath) ||
      !Number.isSafeInteger(service.documentIndex) ||
      service.documentIndex < 0 ||
      (service.selector !== undefined && !objectLabelsValid(service.selector))
    )
      throw new Error('invalid normalized input');
    const resource = resources.get(coordinateKey(service.templatePath, service.documentIndex));
    if (
      !resource ||
      resource.kind !== 'Service' ||
      resource.name !== service.name ||
      resource.namespace !== service.namespace
    )
      throw new Error('invalid normalized input');
    const key = serviceKey(service.namespace, service.name);
    if (services.has(key)) throw new Error('invalid normalized input');
    services.set(key, service);
  }

  let uncertain = false;
  for (const template of snapshot.templates) {
    if (
      !template ||
      !template.chart ||
      template.chart.name !== snapshot.inventory.chart.name ||
      template.chart.version !== snapshot.inventory.chart.version ||
      template.renderRevision !== snapshot.inventory.renderRevision ||
      !identifier(template.namespace) ||
      !identifier(template.name) ||
      !identifier(template.workloadKind) ||
      !pathValid(template.templatePath) ||
      !Number.isSafeInteger(template.documentIndex) ||
      template.documentIndex < 0 ||
      !objectLabelsValid(template.labels)
    )
      throw new Error('invalid normalized input');
    const resource = resources.get(coordinateKey(template.templatePath, template.documentIndex));
    if (
      !resource ||
      resource.kind !== template.workloadKind ||
      resource.name !== template.name ||
      resource.namespace !== template.namespace ||
      !supportedKinds.has(template.workloadKind)
    )
      uncertain = true;
  }
  return { services, uncertain };
}

/** Compares caller-normalized Service selectors to workload pod-template labels from bound Helm inventories. */
export function compareHelmServiceTargets(input: {
  readonly before: Snapshot;
  readonly after: Snapshot;
}) {
  if (!input?.before || !input?.after) throw new Error('invalid normalized input');
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  const diagnostics: {
    code: 'render-unavailable' | 'unresolved-or-unsupported-template';
    evidenceLevel: 'static_tool';
  }[] = [];
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    diagnostics.push({ code: 'render-unavailable', evidenceLevel: 'static_tool' });
    return { losses: [], diagnostics, evidenceCeiling: 'static_tool' as const };
  }
  if (before.uncertain || after.uncertain) {
    diagnostics.push({ code: 'unresolved-or-unsupported-template', evidenceLevel: 'static_tool' });
    return { losses: [], diagnostics, evidenceCeiling: 'static_tool' as const };
  }

  const losses = [...before.services].flatMap(([key, prior]) => {
    const retained = after.services.get(key);
    if (
      !retained ||
      !prior.selector ||
      Object.keys(prior.selector).length === 0 ||
      !retained.selector ||
      Object.keys(retained.selector).length === 0
    )
      return [];
    const priorMatches = input.before.templates.some(
      (template) =>
        template.namespace === prior.namespace &&
        template.workloadKind &&
        supportedKinds.has(template.workloadKind) &&
        selectorMatches(prior.selector!, template.labels),
    );
    const afterMatches = input.after.templates.some(
      (template) =>
        template.namespace === retained.namespace &&
        template.workloadKind &&
        supportedKinds.has(template.workloadKind) &&
        selectorMatches(retained.selector!, template.labels),
    );
    if (!priorMatches || afterMatches) return [];
    return [
      {
        code: 'service-targets-disappeared' as const,
        service: {
          name: prior.name,
          namespace: prior.namespace,
          source: { templatePath: prior.templatePath, documentIndex: prior.documentIndex },
        },
        evidenceLevel: 'static_tool' as const,
      },
    ];
  });
  return { losses, diagnostics, evidenceCeiling: 'static_tool' as const };
}
