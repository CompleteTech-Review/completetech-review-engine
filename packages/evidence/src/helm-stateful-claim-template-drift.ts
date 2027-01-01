export interface HelmStatefulClaimRender {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly unknown[];
  }[];
}

export interface HelmStatefulClaimTemplateFinding {
  readonly code: 'potential-backing-claim-change';
  readonly evidenceLevel: 'static_tool';
  readonly workload: {
    readonly kind: 'StatefulSet';
    readonly name: string;
    readonly namespace: string;
  };
  readonly container: string;
  readonly mountPath: string;
  readonly beforeClaimTemplate: string;
  readonly afterClaimTemplate: string;
  readonly affectedOrdinals: { readonly first: number; readonly last: number };
  readonly beforeLocation: { readonly templatePath: string; readonly documentIndex: number };
  readonly afterLocation: { readonly templatePath: string; readonly documentIndex: number };
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const ident = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256;
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  !value.startsWith('/') &&
  !value.split('/').includes('..');
const key = (...parts: unknown[]) => JSON.stringify(parts);
const own = (item: Record<string, unknown>, field: string) => item[field];

type Mount = { container: string; path: string; claim: string };
type Workload = {
  name: string;
  namespace: string;
  replicas: number;
  mounts: Mount[];
  templatePath: string;
  documentIndex: number;
};

function readRender(render: HelmStatefulClaimRender): {
  workloads: Map<string, Workload>;
  ambiguous: boolean;
} {
  const workloads = new Map<string, Workload>();
  let ambiguous = false;
  if (!render || !Array.isArray(render.templates) || render.templates.length > 1000)
    return { workloads, ambiguous: true };
  let total = 0;
  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      return { workloads, ambiguous: true };
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      total += 1;
      if (total > 10000) return { workloads, ambiguous: true };
      const doc = template.documents[documentIndex];
      if (!record(doc) || doc.apiVersion !== 'apps/v1' || doc.kind !== 'StatefulSet') continue;
      const metadata = own(doc, 'metadata');
      const spec = own(doc, 'spec');
      const podTemplate = record(spec) ? own(spec, 'template') : undefined;
      const podSpec = record(podTemplate) ? own(podTemplate, 'spec') : undefined;
      if (
        !record(metadata) ||
        !ident(own(metadata, 'name')) ||
        !ident(own(metadata, 'namespace')) ||
        !record(spec) ||
        !record(podSpec) ||
        !Number.isSafeInteger(own(spec, 'replicas')) ||
        (own(spec, 'replicas') as number) < 0
      ) {
        ambiguous = true;
        continue;
      }
      const claimsRaw = own(spec, 'volumeClaimTemplates');
      const containersRaw = own(podSpec, 'containers');
      if (!Array.isArray(claimsRaw) || !Array.isArray(containersRaw)) {
        ambiguous = true;
        continue;
      }
      const claims = new Set<string>();
      let malformed = false;
      for (const claim of claimsRaw) {
        const claimMeta = record(claim) ? own(claim, 'metadata') : undefined;
        const name = record(claimMeta) ? own(claimMeta, 'name') : undefined;
        if (!ident(name) || claims.has(name)) malformed = true;
        else claims.add(name);
      }
      const mounts: Mount[] = [];
      const mountKeys = new Set<string>();
      for (const container of containersRaw) {
        if (!record(container) || !ident(own(container, 'name'))) {
          malformed = true;
          continue;
        }
        const entries = own(container, 'volumeMounts');
        if (entries === undefined) continue;
        if (!Array.isArray(entries)) {
          malformed = true;
          continue;
        }
        for (const entry of entries) {
          if (!record(entry) || !ident(own(entry, 'name')) || !ident(own(entry, 'mountPath'))) {
            malformed = true;
            continue;
          }
          const mountKey = key(own(container, 'name'), own(entry, 'mountPath'));
          if (mountKeys.has(mountKey) || !claims.has(own(entry, 'name') as string))
            malformed = true;
          mountKeys.add(mountKey);
          mounts.push({
            container: own(container, 'name') as string,
            path: own(entry, 'mountPath') as string,
            claim: own(entry, 'name') as string,
          });
        }
      }
      const namespace = own(metadata, 'namespace') as string;
      const name = own(metadata, 'name') as string;
      const workloadKey = key(namespace, name);
      if (malformed || workloads.has(workloadKey)) {
        ambiguous = true;
        continue;
      }
      workloads.set(workloadKey, {
        name,
        namespace,
        replicas: own(spec, 'replicas') as number,
        mounts,
        templatePath: template.path,
        documentIndex,
      });
    }
  }
  return { workloads, ambiguous };
}

/** Finds possible StatefulSet claim identity changes for mount paths retained by both revisions. */
export function inspectHelmStatefulClaimTemplateDrift(input: {
  readonly before: HelmStatefulClaimRender;
  readonly after: HelmStatefulClaimRender;
}) {
  if (!input || !input.before || !input.after) throw new Error('invalid normalized input');
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return { status: 'inconclusive' as const, findings: [], unscored: true };
  const before = readRender(input.before);
  const after = readRender(input.after);
  if (before.ambiguous || after.ambiguous)
    return { status: 'inconclusive' as const, findings: [], unscored: true };
  const findings: HelmStatefulClaimTemplateFinding[] = [];
  for (const [workloadKey, oldWorkload] of before.workloads) {
    const newWorkload = after.workloads.get(workloadKey);
    if (!newWorkload) continue;
    for (const oldMount of oldWorkload.mounts) {
      const newMount = newWorkload.mounts.find(
        (mount) => mount.container === oldMount.container && mount.path === oldMount.path,
      );
      if (!newMount || newMount.claim === oldMount.claim) continue;
      const last = Math.min(oldWorkload.replicas, newWorkload.replicas) - 1;
      if (last < 0) continue;
      findings.push({
        code: 'potential-backing-claim-change',
        evidenceLevel: 'static_tool',
        workload: { kind: 'StatefulSet', name: oldWorkload.name, namespace: oldWorkload.namespace },
        container: oldMount.container,
        mountPath: oldMount.path,
        beforeClaimTemplate: oldMount.claim,
        afterClaimTemplate: newMount.claim,
        affectedOrdinals: { first: 0, last },
        beforeLocation: {
          templatePath: oldWorkload.templatePath,
          documentIndex: oldWorkload.documentIndex,
        },
        afterLocation: {
          templatePath: newWorkload.templatePath,
          documentIndex: newWorkload.documentIndex,
        },
      });
    }
  }
  findings.sort(
    (a, b) =>
      a.workload.namespace.localeCompare(b.workload.namespace) ||
      a.workload.name.localeCompare(b.workload.name) ||
      a.container.localeCompare(b.container) ||
      a.mountPath.localeCompare(b.mountPath),
  );
  return { status: 'complete' as const, findings, unscored: false };
}
