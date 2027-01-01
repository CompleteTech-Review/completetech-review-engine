import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export interface HelmBlockDeviceTemplate {
  readonly path: string;
  readonly documents: readonly unknown[];
}
export interface HelmBlockDeviceResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}
export interface HelmBlockDeviceContainer {
  readonly group: 'containers' | 'initContainers';
  readonly index: number;
  readonly name?: string;
}
type Context = {
  readonly evidenceLevel: 'static_tool';
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: HelmBlockDeviceResource;
};
type Finding = Context & {
  readonly code: 'dangling-volume-device' | 'filesystem-claim-used-as-device';
  readonly container: HelmBlockDeviceContainer;
  readonly volumeName: string;
  readonly devicePath?: string;
  readonly claimName?: string;
};
type Diagnostic =
  | { readonly code: 'render-failed' | 'render-incomplete'; readonly evidenceLevel: 'static_tool' }
  | (Context & {
      readonly code:
        | 'malformed-pod-spec'
        | 'unsupported-volume-device'
        | 'claim-mode-unknown'
        | 'duplicate-device-path'
        | 'device-mount-conflict'
        | 'traversal-limit-exceeded';
      readonly container?: HelmBlockDeviceContainer;
      readonly volumeName?: string;
      readonly devicePath?: string;
      readonly scope?: string;
    });
export interface HelmBlockVolumeDeviceResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly findings: readonly Finding[];
  readonly diagnostics: readonly Diagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10000;
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(v);
const validPath = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 512 && !v.includes('\0');
const rec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const get = (v: unknown, key: string): unknown => (rec(v) ? v[key] : undefined);
const key = (name: string, namespace?: string) => JSON.stringify([namespace ?? null, name]);
function podSpec(
  doc: Record<string, unknown>,
): { spec: Record<string, unknown>; stateful: boolean } | undefined {
  const api = doc.apiVersion;
  const kind = doc.kind;
  if (api === 'v1' && kind === 'Pod') {
    const spec = get(doc, 'spec');
    return rec(spec) ? { spec, stateful: false } : undefined;
  }
  if (
    api === 'apps/v1' &&
    ['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(String(kind))
  ) {
    const spec = get(doc, 'spec');
    const tpl = get(spec, 'template');
    const ps = get(tpl, 'spec');
    return rec(ps) ? { spec: ps, stateful: kind === 'StatefulSet' } : undefined;
  }
  if (api === 'batch/v1' && kind === 'Job') {
    const spec = get(doc, 'spec');
    const tpl = get(spec, 'template');
    const ps = get(tpl, 'spec');
    return rec(ps) ? { spec: ps, stateful: false } : undefined;
  }
  if (api === 'batch/v1' && kind === 'CronJob') {
    const spec = get(doc, 'spec');
    const jt = get(spec, 'jobTemplate');
    const js = get(jt, 'spec');
    const tpl = get(js, 'template');
    const ps = get(tpl, 'spec');
    return rec(ps) ? { spec: ps, stateful: false } : undefined;
  }
  return undefined;
}

/** Checks normalized Helm render documents for block devices without cluster or filesystem access. */
export function validateHelmBlockVolumeDevices(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmBlockDeviceTemplate[];
}): HelmBlockVolumeDeviceResult {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > LIMIT
  )
    throw new Error('invalid normalized input');
  let count = 0;
  const seen = new Set<string>();
  for (const t of input.templates) {
    if (
      !t ||
      typeof t.path !== 'string' ||
      t.path.length > 512 ||
      t.path.startsWith('/') ||
      t.path.split('/').includes('..') ||
      !Array.isArray(t.documents) ||
      seen.has(t.path)
    )
      throw new Error('invalid normalized input');
    seen.add(t.path);
    count += t.documents.length;
    if (count > LIMIT) throw new Error('invalid normalized input');
  }
  const chart = { name: input.chart.name, version: input.chart.version };
  const base = { chart, renderRevision: input.renderRevision };
  if (input.completeness !== 'complete')
    return {
      ...base,
      completeness: input.completeness,
      findings: [],
      diagnostics: [
        {
          code: input.completeness === 'failed' ? 'render-failed' : 'render-incomplete',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };

  const claims = new Map<string, string>();
  for (const t of input.templates)
    for (const d of t.documents) {
      if (!rec(d) || d.apiVersion !== 'v1' || d.kind !== 'PersistentVolumeClaim') continue;
      const m = get(d, 'metadata');
      const n = get(m, 'name');
      const ns = get(m, 'namespace');
      const mode = get(get(d, 'spec'), 'volumeMode');
      if (
        identifier(n) &&
        (ns === undefined || identifier(ns)) &&
        (mode === 'Block' || mode === 'Filesystem')
      )
        claims.set(key(n, ns as string | undefined), mode);
    }
  const findings: Finding[] = [];
  const diagnostics: Diagnostic[] = [];
  const add = (x: Finding | Diagnostic) => {
    if (findings.length + diagnostics.length >= 20000) throw new Error('resource limit');
    if (
      'code' in x &&
      (x.code === 'dangling-volume-device' || x.code === 'filesystem-claim-used-as-device')
    )
      findings.push(x);
    else diagnostics.push(x as Diagnostic);
  };
  for (const t of input.templates)
    for (let di = 0; di < t.documents.length; di++) {
      const d = t.documents[di];
      if (!rec(d)) continue;
      const extracted = podSpec(d);
      if (!extracted) continue;
      const meta = get(d, 'metadata');
      const name = get(meta, 'name');
      const ns = get(meta, 'namespace');
      if (!identifier(name) || (ns !== undefined && !identifier(ns))) continue;
      const resource: HelmBlockDeviceResource = {
        apiVersion: d.apiVersion as string,
        kind: d.kind as string,
        name,
        ...(ns === undefined ? {} : { namespace: ns as string }),
      };
      const context: Context = {
        ...base,
        evidenceLevel: 'static_tool',
        templatePath: t.path,
        documentIndex: di,
        resource,
      };
      const volumes = get(extracted.spec, 'volumes');
      const volumeClaims = new Map<string, string>();
      const volumeNames = new Set<string>();
      let uncertain = false;
      if (volumes !== undefined) {
        if (!Array.isArray(volumes) || volumes.length > 512) {
          uncertain = true;
          add({ ...context, code: 'malformed-pod-spec' });
        } else
          for (const v of volumes) {
            const vn = get(v, 'name');
            if (!rec(v) || !identifier(vn)) {
              uncertain = true;
              add({ ...context, code: 'malformed-pod-spec' });
              continue;
            }
            volumeNames.add(vn);
            const pvc = get(v, 'persistentVolumeClaim');
            const cn = get(pvc, 'claimName');
            if (identifier(cn)) volumeClaims.set(vn, cn);
          }
      }
      if (extracted.stateful) {
        const raw = get(get(d, 'spec'), 'volumeClaimTemplates');
        if (Array.isArray(raw))
          for (const claim of raw) {
            const cm = get(claim, 'metadata');
            const cn = get(cm, 'name');
            const mode = get(get(claim, 'spec'), 'volumeMode');
            if (identifier(cn)) {
              volumeNames.add(cn);
              if (mode === 'Block' || mode === 'Filesystem')
                claims.set(key(cn, ns as string | undefined), mode);
            }
          }
      }
      for (const group of ['containers', 'initContainers'] as const) {
        const cs = get(extracted.spec, group);
        if (cs === undefined) continue;
        if (!Array.isArray(cs) || cs.length > 256) {
          add({ ...context, code: 'traversal-limit-exceeded', scope: group });
          continue;
        }
        for (let ci = 0; ci < cs.length; ci++) {
          const c = cs[ci];
          if (!rec(c)) {
            add({ ...context, code: 'malformed-pod-spec' });
            continue;
          }
          const rn = get(c, 'name');
          const container: HelmBlockDeviceContainer = {
            group,
            index: ci,
            ...(identifier(rn) ? { name: rn } : {}),
          };
          const devices = get(c, 'volumeDevices');
          if (devices === undefined) continue;
          if (!Array.isArray(devices) || devices.length > 256) {
            add({
              ...context,
              code: 'traversal-limit-exceeded',
              container,
              scope: 'volumeDevices',
            });
            continue;
          }
          const paths = new Set<string>();
          const deviceNames = new Set<string>();
          for (const device of devices) {
            const vn = get(device, 'name');
            const path = get(device, 'devicePath');
            if (!rec(device) || !identifier(vn) || !validPath(path)) {
              add({ ...context, code: 'unsupported-volume-device', container });
              continue;
            }
            deviceNames.add(vn);
            if (paths.has(path))
              add({
                ...context,
                code: 'duplicate-device-path',
                container,
                volumeName: vn,
                devicePath: path,
              });
            else paths.add(path);
            if (!volumeNames.has(vn)) {
              if (!uncertain)
                add({
                  ...context,
                  code: 'dangling-volume-device',
                  container,
                  volumeName: vn,
                  devicePath: path,
                });
              continue;
            }
            const claim = volumeClaims.get(vn);
            if (!claim) continue;
            const mode = claims.get(key(claim, ns as string | undefined));
            if (mode === 'Filesystem')
              add({
                ...context,
                code: 'filesystem-claim-used-as-device',
                container,
                volumeName: vn,
                claimName: claim,
                devicePath: path,
              });
            else if (mode !== 'Block')
              add({ ...context, code: 'claim-mode-unknown', container, volumeName: vn });
          }
          const mounts = get(c, 'volumeMounts');
          if (Array.isArray(mounts))
            for (const mount of mounts) {
              const mn = get(mount, 'name');
              if (identifier(mn) && deviceNames.has(mn))
                add({ ...context, code: 'device-mount-conflict', container, volumeName: mn });
            }
        }
      }
    }
  const order = (
    a: { templatePath: string; documentIndex: number; code: string },
    b: { templatePath: string; documentIndex: number; code: string },
  ) =>
    a.templatePath.localeCompare(b.templatePath) ||
    a.documentIndex - b.documentIndex ||
    a.code.localeCompare(b.code);
  findings.sort(order);
  diagnostics.sort((a, b) =>
    !('templatePath' in a) ? -1 : !('templatePath' in b) ? 1 : order(a, b),
  );
  return {
    ...base,
    completeness: input.completeness,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}
