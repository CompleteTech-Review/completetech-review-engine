import type { HelmRenderCompleteness } from './helm-render-inventory.js';
import type {
  HelmResourceIdentity,
  HelmServiceContainer,
  HelmServicePortProtocol,
  HelmTemplateSource,
} from './helm-service-port-retarget.js';
import type { ManifestResource } from './manifest-validation-evidence.js';

export interface HelmPodNamedPortDocument extends ManifestResource {
  /** Required for supported workloads. Only ordinary Pod containers belong here. */
  readonly containers?: readonly HelmServiceContainer[];
}

export interface HelmPodNamedPortRender {
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmPodNamedPortDocument[];
  }[];
}

interface Declaration extends HelmTemplateSource {
  readonly container: string;
  readonly containerPort: number;
  readonly protocol: HelmServicePortProtocol;
}

interface WorkloadIndex {
  readonly workload: HelmResourceIdentity;
  readonly locations: HelmTemplateSource[];
  readonly ports: Map<string, Declaration[]>;
}

interface Finding {
  readonly code: 'pod-named-port-ambiguity';
  readonly workload: HelmResourceIdentity;
  readonly portName: string;
  readonly base: Declaration;
  readonly head: readonly Declaration[];
  readonly evidenceLevel: 'static_tool';
}

type Side = 'base' | 'head';
type Diagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly side: Side;
      readonly completeness: 'incomplete' | 'failed';
    }
  | {
      readonly code: 'ambiguous-workload';
      readonly side: Side;
      readonly workload: HelmResourceIdentity;
      readonly locations: readonly HelmTemplateSource[];
    };

const LIMIT = 10_000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function supported({ apiVersion, kind }: HelmResourceIdentity): boolean {
  return (
    (apiVersion === 'v1' && kind === 'Pod') ||
    (apiVersion === 'apps/v1' &&
      ['Deployment', 'ReplicaSet', 'StatefulSet', 'DaemonSet'].includes(kind)) ||
    (apiVersion === 'batch/v1' && (kind === 'Job' || kind === 'CronJob'))
  );
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const compareWorkloads = (a: HelmResourceIdentity, b: HelmResourceIdentity) =>
  compare(a.namespace ?? '', b.namespace ?? '') ||
  compare(a.apiVersion, b.apiVersion) ||
  compare(a.kind, b.kind) ||
  compare(a.name, b.name);

function indexPorts(
  containers: readonly HelmServiceContainer[] | undefined,
  source: HelmTemplateSource,
  totals: { containers: number; ports: number },
): Map<string, Declaration[]> {
  if (!Array.isArray(containers)) invalid();
  totals.containers += containers.length;
  if (totals.containers > LIMIT) invalid();

  const ports = new Map<string, Declaration[]>();
  const names = new Set<string>();
  for (const container of containers) {
    if (
      !identifier(container?.name) ||
      names.has(container.name) ||
      !Array.isArray(container.ports)
    )
      invalid();
    names.add(container.name);
    totals.ports += container.ports.length;
    if (totals.ports > LIMIT) invalid();

    const seen = new Set<string>();
    for (const port of container.ports) {
      if (
        !port ||
        typeof port !== 'object' ||
        Array.isArray(port) ||
        !Number.isSafeInteger(port.containerPort) ||
        port.containerPort < 1 ||
        port.containerPort > 65535 ||
        (port.protocol !== undefined && !['TCP', 'UDP', 'SCTP'].includes(port.protocol)) ||
        (port.name !== undefined && !identifier(port.name))
      )
        invalid();
      if (port.name === undefined) continue;

      const protocol = port.protocol ?? 'TCP';
      const key = JSON.stringify([port.name, port.containerPort, protocol]);
      if (seen.has(key)) continue;
      seen.add(key);
      const declarations = ports.get(port.name) ?? [];
      declarations.push({
        container: container.name,
        containerPort: port.containerPort,
        protocol,
        ...source,
      });
      ports.set(port.name, declarations);
    }
  }
  return ports;
}

function collect(render: HelmPodNamedPortRender) {
  if (
    !render ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMIT
  )
    invalid();

  let documents = 0;
  const totals = { containers: 0, ports: 0 };
  const sources = new Set<string>();
  const workloads = new Map<string, WorkloadIndex>();
  for (const template of render.templates) {
    if (!pathValid(template?.path) || !Array.isArray(template.documents)) invalid();
    documents += template.documents.length;
    if (documents > LIMIT) invalid();
    for (const doc of template.documents) {
      if (
        !doc ||
        !Number.isSafeInteger(doc.documentIndex) ||
        doc.documentIndex < 0 ||
        !identifier(doc.apiVersion) ||
        !identifier(doc.kind) ||
        !identifier(doc.name) ||
        (doc.namespace !== undefined && !identifier(doc.namespace))
      )
        invalid();
      const sourceKey = JSON.stringify([template.path, doc.documentIndex]);
      if (sources.has(sourceKey)) invalid();
      sources.add(sourceKey);
      if (!supported(doc)) continue;

      const { apiVersion, kind, name, namespace } = doc;
      const key = JSON.stringify([apiVersion, kind, name, namespace ?? null]);
      const source = { templatePath: template.path, documentIndex: doc.documentIndex };
      const ports = indexPorts(doc.containers, source, totals);
      const prior = workloads.get(key);
      if (prior) {
        // A second Pod template cannot contribute declarations to the first.
        prior.locations.push(source);
      } else {
        workloads.set(key, {
          workload: { apiVersion, kind, name, ...(namespace === undefined ? {} : { namespace }) },
          locations: [source],
          ports,
        });
      }
    }
  }
  return workloads;
}

/** Compare caller-normalized Pod templates without resolving consumers of their port names. */
export function compareHelmPodNamedPortAmbiguity(input: {
  readonly base: HelmPodNamedPortRender;
  readonly head: HelmPodNamedPortRender;
}) {
  if (!input) invalid();
  const base = collect(input.base);
  const head = collect(input.head);
  const diagnostics: Diagnostic[] = [];
  const findings: Finding[] = [];
  const evidenceCeiling = 'static_tool' as const;
  for (const side of ['base', 'head'] as const) {
    const { completeness } = input[side];
    if (completeness !== 'complete')
      diagnostics.push({ code: 'render-unavailable', side, completeness });
  }
  if (diagnostics.length)
    return { status: 'inconclusive' as const, findings, diagnostics, evidenceCeiling };

  for (const [side, index] of [
    ['base', base],
    ['head', head],
  ] as const) {
    for (const { workload, locations } of index.values()) {
      if (locations.length < 2) continue;
      locations.sort(
        (a, b) => compare(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex,
      );
      diagnostics.push({ code: 'ambiguous-workload', side, workload, locations });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.side, b.side) ||
      (a.code === 'ambiguous-workload' && b.code === 'ambiguous-workload'
        ? compareWorkloads(a.workload, b.workload)
        : 0),
  );

  for (const [key, before] of base) {
    const after = head.get(key);
    if (!after || before.locations.length !== 1 || after.locations.length !== 1) continue;
    for (const [portName, previous] of before.ports) {
      if (previous.length !== 1) continue;
      const current = after.ports.get(portName);
      if (!current || !current.some((port) => port.container !== current[0]!.container)) continue;
      current.sort(
        (a, b) =>
          compare(a.container, b.container) ||
          a.containerPort - b.containerPort ||
          compare(a.protocol, b.protocol),
      );
      findings.push({
        code: 'pod-named-port-ambiguity',
        workload: before.workload,
        portName,
        base: previous[0]!,
        head: current,
        evidenceLevel: 'static_tool',
      });
    }
  }
  findings.sort(
    (a, b) => compareWorkloads(a.workload, b.workload) || compare(a.portName, b.portName),
  );
  return {
    status: diagnostics.length ? ('inconclusive' as const) : ('complete' as const),
    findings,
    diagnostics,
    evidenceCeiling,
  };
}
