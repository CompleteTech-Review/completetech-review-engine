import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

interface Source {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface RenderedService extends Source {
  readonly apiVersion: 'v1';
  readonly kind: 'Service';
  readonly namespace?: string;
  readonly name: string;
  readonly type?: 'ExternalName' | 'ClusterIP' | 'NodePort' | 'LoadBalancer';
  readonly externalName?: string;
}

interface Render {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly services: readonly RenderedService[];
}

interface Edge {
  readonly service: string;
  readonly target: string;
  readonly beforeTarget?: string;
  readonly beforeSource?: Source;
  readonly afterSource: Source;
}

interface Finding {
  code: 'service-alias-self-loop' | 'service-alias-cycle';
  witness: Edge[];
  incoming: Edge[];
  evidenceLevel: 'static_tool';
}

type Diagnostic =
  | {
      code: 'render-unavailable';
      evidenceLevel: 'static_tool';
    }
  | {
      code:
        | 'missing-namespace'
        | 'duplicate-service'
        | 'short-name'
        | 'outside-domain'
        | 'unsupported-name'
        | 'missing-target'
        | 'ambiguous-target';
      side: 'before' | 'after';
      service: string;
      sources: Source[];
      evidenceLevel: 'static_tool';
    };

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const label = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);

function dnsName(value: unknown): string {
  if (typeof value !== 'string' || value.length > 254 || !/^[a-zA-Z0-9.-]+$/.test(value))
    throw new Error('invalid normalized input');
  const name = value.toLowerCase().replace(/\.$/, '');
  if (name.length > 253 || !name.split('.').every(label))
    throw new Error('invalid normalized input');
  return name;
}

function metadata(render: Render) {
  if (
    !render ||
    !identifier(render.chart?.name) ||
    !identifier(render.chart.version) ||
    !identifier(render.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.services) ||
    render.services.length > 10_000
  )
    throw new Error('invalid normalized input');
  return {
    chart: { name: render.chart.name, version: render.chart.version },
    renderRevision: render.renderRevision,
    completeness: render.completeness,
  };
}

interface Declaration {
  source: Source;
  alias?: string;
}

type Inventory = Map<string, Declaration[]>;

function indexServices(services: readonly RenderedService[]): Inventory {
  const inventory: Inventory = new Map();
  const locations = new Set<string>();
  for (const service of services) {
    if (
      !service ||
      service.kind !== 'Service' ||
      service.apiVersion !== 'v1' ||
      !label(service.name) ||
      (service.namespace !== undefined && !label(service.namespace)) ||
      typeof service.templatePath !== 'string' ||
      service.templatePath.length > 512 ||
      !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(service.templatePath) ||
      service.templatePath.split('/').some((part) => part === '.' || part === '..') ||
      !Number.isSafeInteger(service.documentIndex) ||
      service.documentIndex < 0 ||
      (service.type !== undefined &&
        !['ExternalName', 'ClusterIP', 'NodePort', 'LoadBalancer'].includes(service.type))
    )
      throw new Error('invalid normalized input');
    const { templatePath, documentIndex } = service;
    const location = `${templatePath}:${documentIndex}`;
    if (locations.has(location)) throw new Error('invalid normalized input');
    locations.add(location);

    const id = `${service.namespace ?? ''}/${service.name}`;
    const declarations = inventory.get(id) ?? [];
    const declaration: Declaration = { source: { templatePath, documentIndex } };
    if (service.type === 'ExternalName') declaration.alias = dnsName(service.externalName);
    else if (service.externalName !== undefined) dnsName(service.externalName);
    declarations.push(declaration);
    inventory.set(id, declarations);
  }
  return inventory;
}

function buildGraph(
  inventory: Inventory,
  domain: string,
  side: 'before' | 'after',
  diagnostics: Diagnostic[],
) {
  const edges = new Map<string, string>();
  for (const service of [...inventory.keys()].sort()) {
    const declarations = inventory.get(service)!;
    const diagnose = (code: Exclude<Diagnostic['code'], 'render-unavailable'>) => {
      const sources = declarations
        .map((d) => d.source)
        .sort((a, b) =>
          a.templatePath < b.templatePath
            ? -1
            : a.templatePath > b.templatePath
              ? 1
              : a.documentIndex - b.documentIndex,
        );
      diagnostics.push({ code, side, service, sources, evidenceLevel: 'static_tool' });
    };
    if (service.startsWith('/')) {
      diagnose('missing-namespace');
      continue;
    }
    if (declarations.length > 1) {
      diagnose('duplicate-service');
      continue;
    }
    const { alias } = declarations[0]!;
    if (!alias) continue;
    const [name, namespace, marker, ...suffix] = alias.split('.');
    if (!marker || (marker === 'svc' && suffix.length === 0)) diagnose('short-name');
    else if (!alias.endsWith('.' + domain)) diagnose('outside-domain');
    else if (marker !== 'svc' || suffix.join('.') !== domain) diagnose('unsupported-name');
    else {
      const target = `${namespace}/${name}`;
      const matches = inventory.get(target);
      if (!matches) diagnose('missing-target');
      else if (matches.length > 1) diagnose('ambiguous-target');
      else edges.set(service, target);
    }
  }
  return { inventory, edges };
}

// Every Service has at most one outgoing edge. Removing zero-indegree vertices
// leaves exactly the cycles, in the same sorted order as the input graph.
function partition(edges: Map<string, string>) {
  const indegree = new Map<string, number>();
  for (const id of edges.keys()) indegree.set(id, 0);
  for (const target of edges.values()) {
    if (indegree.has(target)) indegree.set(target, indegree.get(target)! + 1);
  }
  const removed: string[] = [];
  for (const [id, count] of indegree) if (count === 0) removed.push(id);
  for (const id of removed) {
    indegree.delete(id);
    const target = edges.get(id)!;
    const count = indegree.get(target);
    if (count === undefined) continue;
    indegree.set(target, count - 1);
    if (count === 1) removed.push(target);
  }
  return { members: new Set(indegree.keys()), removed };
}

type Graph = ReturnType<typeof buildGraph>;

function newLoops(before: Graph, after: Graph) {
  const current = after.edges;
  const edge = (service: string): Edge => {
    const previous = before.inventory.get(service);
    const beforeTarget = before.edges.get(service);
    return {
      service,
      target: current.get(service)!,
      ...(beforeTarget ? { beforeTarget } : {}),
      ...(previous?.length === 1 ? { beforeSource: previous[0]!.source } : {}),
      afterSource: after.inventory.get(service)![0]!.source,
    };
  };
  const { members, removed } = partition(current);
  const findings: Finding[] = [];
  const owner = new Map<string, Finding>();
  for (const start of members) {
    const witness: Edge[] = [];
    let id = start;
    do {
      members.delete(id);
      witness.push(edge(id));
      id = current.get(id)!;
    } while (id !== start);

    // With one fixed domain the normalized FQDN uniquely identifies the target.
    // A duplicate in the baseline can hide an old edge, but a new member or a
    // changed alias at any unambiguous source proves this cycle is new.
    const introduced = witness.some(({ service }) => {
      const previous = before.inventory.get(service);
      return (
        !previous ||
        (previous.length === 1 && previous[0]!.alias !== after.inventory.get(service)![0]!.alias)
      );
    });
    if (!introduced) continue;
    const finding: Finding = {
      code: witness.length === 1 ? 'service-alias-self-loop' : 'service-alias-cycle',
      witness,
      incoming: [],
      evidenceLevel: 'static_tool',
    };
    findings.push(finding);
    for (const member of witness) owner.set(member.service, finding);
  }

  // Visit each tail from the cycle outwards, then emit in identity order.
  for (const id of removed.reverse()) {
    const finding = owner.get(current.get(id)!);
    if (finding) owner.set(id, finding);
  }
  for (const id of removed.sort()) owner.get(id)?.incoming.push(edge(id));
  return findings;
}

/** Compare normalized Service inventories without resolving names outside either render. */
export function inspectHelmNetworkServiceAliasLoops(input: {
  readonly clusterDomain: string;
  readonly before: Render;
  readonly after: Render;
}) {
  const clusterDomain = dnsName(input?.clusterDomain);
  const before = metadata(input.before);
  const after = metadata(input.after);
  if (before.chart.name !== after.chart.name) throw new Error('invalid normalized input');
  const base = indexServices(input.before.services);
  const head = indexServices(input.after.services);
  const diagnostics: Diagnostic[] = [];
  const result = {
    schemaVersion: 'helm-network-service-alias-loops/v1' as const,
    before,
    after,
    clusterDomain,
    diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
  if (before.completeness !== 'complete' || after.completeness !== 'complete') {
    diagnostics.push({ code: 'render-unavailable', evidenceLevel: 'static_tool' });
    return { ...result, status: 'inconclusive' as const, findings: [] as Finding[] };
  }
  const prior = buildGraph(base, clusterDomain, 'before', diagnostics);
  const current = buildGraph(head, clusterDomain, 'after', diagnostics);
  return { ...result, status: 'complete' as const, findings: newLoops(prior, current) };
}
