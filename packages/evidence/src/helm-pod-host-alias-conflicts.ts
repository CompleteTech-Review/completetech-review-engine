import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

const LIMITS = {
  maxTemplates: 10000,
  maxDocuments: 10000,
  maxAliasesPerPod: 256,
  maxHostnamesPerAlias: 256,
  maxFindings: 10000,
} as const;
type Render = {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly { readonly path: string; readonly documents: readonly unknown[] }[];
};
type Family = 'ipv4' | 'ipv6';
type Resource = {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};
type Location = {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: Resource;
  readonly hostAliasIndex: number;
  readonly hostnameIndex: number;
};
export type HelmPodHostAliasConflictFinding = {
  readonly code: 'competing-host-alias-addresses';
  readonly evidenceLevel: 'static_tool';
  readonly hostname: string;
  readonly addressFamily: Family;
  readonly addresses: readonly string[];
  readonly locations: readonly Location[];
  readonly resource: Resource;
};
export type HelmPodHostAliasConflictDiagnostic =
  | {
      readonly code: 'render-failed' | 'render-incomplete' | 'unresolved-host-alias-value';
      readonly evidenceLevel: 'static_tool';
      readonly templatePath?: string;
      readonly documentIndex?: number;
      readonly resource?: Resource;
      readonly hostAliasIndex?: number;
      readonly hostnameIndex?: number;
    }
  | {
      readonly code: 'malformed-host-alias-list' | 'malformed-host-alias-entry';
      readonly evidenceLevel: 'static_tool';
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: Resource;
      readonly hostAliasIndex?: number;
    };
export type HelmPodHostAliasConflictResult = {
  readonly status: 'complete' | 'inconclusive';
  readonly baseChart: HelmChartIdentity;
  readonly headChart: HelmChartIdentity;
  readonly findings: readonly HelmPodHostAliasConflictFinding[];
  readonly diagnostics: readonly HelmPodHostAliasConflictDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (r: Record<string, unknown>, k: string): unknown =>
  Object.hasOwn(r, k) ? r[k] : undefined;
const ident = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(v);
const pathValid = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(v);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const resourceKey = (r: Resource) =>
  JSON.stringify([r.apiVersion, r.kind, r.name, r.namespace ?? null]);
const findingKey = (r: Resource, h: string, f: Family) => JSON.stringify([resourceKey(r), h, f]);
const unresolved = (s: string) => /(?:\{\{|\$\{|<no value>)/.test(s);
function family(address: string): Family | undefined {
  if (
    /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(
      address,
    )
  )
    return 'ipv4';
  if (address.includes(':') && /^[0-9a-f:]+$/.test(address) && address.length <= 39) return 'ipv6';
  return undefined;
}
function podSpec(
  doc: Record<string, unknown>,
  api: string,
  kind: string,
): Record<string, unknown> | undefined {
  const spec = own(doc, 'spec');
  if (!isRecord(spec)) return undefined;
  if (api === 'v1' && kind === 'Pod') return spec;
  if (api === 'batch/v1' && kind === 'CronJob') {
    const job = own(spec, 'jobTemplate');
    const js = isRecord(job) ? own(job, 'spec') : undefined;
    const template = isRecord(js) ? own(js, 'template') : undefined;
    const ps = isRecord(template) ? own(template, 'spec') : undefined;
    return isRecord(ps) ? ps : undefined;
  }
  if (
    (api === 'apps/v1' &&
      ['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(kind)) ||
    (api === 'batch/v1' && kind === 'Job')
  ) {
    const template = own(spec, 'template');
    const ps = isRecord(template) ? own(template, 'spec') : undefined;
    return isRecord(ps) ? ps : undefined;
  }
  return undefined;
}
function validate(render: Render): void {
  if (
    !render ||
    !render.chart ||
    !ident(render.chart.name) ||
    !ident(render.chart.version) ||
    !ident(render.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > LIMITS.maxTemplates
  )
    throw new Error('invalid normalized input');
  let count = 0;
  const paths = new Set<string>();
  for (const template of render.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      paths.has(template.path) ||
      !Array.isArray(template.documents)
    )
      throw new Error('invalid normalized input');
    paths.add(template.path);
    count += template.documents.length;
    if (count > LIMITS.maxDocuments) throw new Error('invalid normalized input');
  }
}
function scan(render: Render) {
  const groups = new Map<
    string,
    {
      resource: Resource;
      hostname: string;
      addressFamily: Family;
      addresses: Set<string>;
      locations: Location[];
    }
  >();
  const diagnostics: HelmPodHostAliasConflictDiagnostic[] = [];
  for (const template of render.templates)
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (!isRecord(doc)) continue;
      const api = own(doc, 'apiVersion'),
        kind = own(doc, 'kind');
      if (!ident(api) || !ident(kind)) continue;
      const spec = podSpec(doc, api, kind);
      if (!spec) continue;
      const meta = own(doc, 'metadata');
      if (!isRecord(meta)) continue;
      const name = own(meta, 'name'),
        namespace = own(meta, 'namespace');
      if (!ident(name) || (namespace !== undefined && !ident(namespace))) continue;
      const resource: Resource = {
        apiVersion: api,
        kind,
        name,
        ...(namespace === undefined ? {} : { namespace }),
      };
      const aliases = own(spec, 'hostAliases');
      if (aliases === undefined) continue;
      if (!Array.isArray(aliases) || aliases.length > LIMITS.maxAliasesPerPod) {
        diagnostics.push({
          code: 'malformed-host-alias-list',
          evidenceLevel: 'static_tool',
          templatePath: template.path,
          documentIndex,
          resource,
        });
        continue;
      }
      aliases.forEach((entry, hostAliasIndex) => {
        if (
          !isRecord(entry) ||
          !Array.isArray(own(entry, 'hostnames')) ||
          (own(entry, 'hostnames') as unknown[]).length > LIMITS.maxHostnamesPerAlias
        ) {
          diagnostics.push({
            code: 'malformed-host-alias-entry',
            evidenceLevel: 'static_tool',
            templatePath: template.path,
            documentIndex,
            resource,
            hostAliasIndex,
          });
          return;
        }
        const ip = own(entry, 'ip');
        const hostnames = own(entry, 'hostnames') as unknown[];
        if (typeof ip !== 'string' || unresolved(ip)) {
          diagnostics.push({
            code: 'unresolved-host-alias-value',
            evidenceLevel: 'static_tool',
            templatePath: template.path,
            documentIndex,
            resource,
            hostAliasIndex,
          });
          return;
        }
        const addressFamily = family(ip);
        if (!addressFamily) {
          diagnostics.push({
            code: 'malformed-host-alias-entry',
            evidenceLevel: 'static_tool',
            templatePath: template.path,
            documentIndex,
            resource,
            hostAliasIndex,
          });
          return;
        }
        hostnames.forEach((hostname, hostnameIndex) => {
          if (typeof hostname !== 'string' || unresolved(hostname)) {
            diagnostics.push({
              code: 'unresolved-host-alias-value',
              evidenceLevel: 'static_tool',
              templatePath: template.path,
              documentIndex,
              resource,
              hostAliasIndex,
              hostnameIndex,
            });
            return;
          }
          // The decoder supplies canonical lowercase DNS names and canonical address text.
          if (
            hostname !== hostname.toLowerCase() ||
            hostname.endsWith('.') ||
            hostname.length > 253 ||
            !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(
              hostname,
            )
          ) {
            diagnostics.push({
              code: 'malformed-host-alias-entry',
              evidenceLevel: 'static_tool',
              templatePath: template.path,
              documentIndex,
              resource,
              hostAliasIndex,
            });
            return;
          }
          const key = JSON.stringify([resourceKey(resource), hostname, addressFamily]);
          let group = groups.get(key);
          if (!group) {
            group = { resource, hostname, addressFamily, addresses: new Set(), locations: [] };
            groups.set(key, group);
          }
          group.addresses.add(ip);
          group.locations.push({
            templatePath: template.path,
            documentIndex,
            resource,
            hostAliasIndex,
            hostnameIndex,
          });
        });
      });
    }
  return { groups, diagnostics };
}

/** Compares complete caller-decoded Helm renders and reports newly competing hostAliases within each pod spec. */
export function findHelmPodHostAliasConflicts(input: {
  readonly base: Render;
  readonly head: Render;
}): HelmPodHostAliasConflictResult {
  validate(input?.base);
  validate(input?.head);
  const baseChart = { ...input.base.chart },
    headChart = { ...input.head.chart };
  if (input.base.completeness !== 'complete' || input.head.completeness !== 'complete') {
    const code =
      input.base.completeness === 'failed' || input.head.completeness === 'failed'
        ? 'render-failed'
        : 'render-incomplete';
    return {
      status: 'inconclusive',
      baseChart,
      headChart,
      findings: [],
      diagnostics: [{ code, evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }
  const before = scan(input.base),
    after = scan(input.head);
  const findings: HelmPodHostAliasConflictFinding[] = [];
  for (const [key, group] of after.groups) {
    if (group.addresses.size < 2 || (before.groups.get(key)?.addresses.size ?? 0) > 1) continue;
    const addresses = [...group.addresses].sort(compare);
    const locations = [...group.locations].sort((a, b) =>
      compare(
        JSON.stringify([a.templatePath, a.documentIndex, a.hostAliasIndex, a.hostnameIndex]),
        JSON.stringify([b.templatePath, b.documentIndex, b.hostAliasIndex, b.hostnameIndex]),
      ),
    );
    findings.push({
      code: 'competing-host-alias-addresses',
      evidenceLevel: 'static_tool',
      hostname: group.hostname,
      addressFamily: group.addressFamily,
      addresses,
      locations,
      resource: group.resource,
    });
    if (findings.length > LIMITS.maxFindings) throw new Error('resource limit');
  }
  findings.sort((a, b) =>
    compare(
      findingKey(a.resource, a.hostname, a.addressFamily),
      findingKey(b.resource, b.hostname, b.addressFamily),
    ),
  );
  const diagnostics = [...before.diagnostics, ...after.diagnostics].sort((a, b) =>
    compare(JSON.stringify(a), JSON.stringify(b)),
  );
  return {
    status: 'complete',
    baseChart,
    headChart,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
