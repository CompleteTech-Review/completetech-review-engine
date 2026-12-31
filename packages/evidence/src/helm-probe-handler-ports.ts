export type HelmProbeHandlerCompleteness = 'complete' | 'incomplete' | 'failed';
type ProbeKind = 'readiness' | 'liveness' | 'startup';
type PortStatus = 'resolved' | 'missing' | 'unknown' | 'ambiguous';

interface Container {
  readonly name: string;
  readonly ports?: readonly { readonly name?: string; readonly containerPort: number }[];
  readonly readinessProbe?: unknown;
  readonly livenessProbe?: unknown;
  readonly startupProbe?: unknown;
}
interface Document {
  readonly documentIndex: number;
  readonly workload: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly containers: readonly Container[];
  };
}
interface Render {
  readonly completeness: HelmProbeHandlerCompleteness;
  readonly templates: readonly { readonly path: string; readonly documents: readonly Document[] }[];
}
interface Entry {
  readonly key: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly workload: { readonly kind: string; readonly name: string; readonly namespace?: string };
  readonly container: string;
  readonly probeKind: ProbeKind;
  readonly protocol: 'http' | 'tcp';
  readonly target: string;
  readonly status: PortStatus;
  readonly containerPort?: number;
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const probeKinds = [
  ['readiness', 'readinessProbe'],
  ['liveness', 'livenessProbe'],
  ['startup', 'startupProbe'],
] as const;

function collect(render: Render): Entry[] {
  let count = 0;
  const docKeys = new Set<string>();
  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    count += template.documents.length;
    if (count > LIMIT) throw new Error('invalid normalized input');
    for (const document of template.documents) {
      const workload = document?.workload;
      if (
        !Number.isSafeInteger(document?.documentIndex) ||
        document.documentIndex < 0 ||
        !workload ||
        !identifier(workload.kind) ||
        !identifier(workload.name) ||
        (workload.namespace !== undefined && !identifier(workload.namespace)) ||
        !Array.isArray(workload.containers) ||
        workload.containers.length > LIMIT
      )
        throw new Error('invalid normalized input');
      const docKey = JSON.stringify([template.path, document.documentIndex]);
      if (docKeys.has(docKey)) throw new Error('invalid normalized input');
      docKeys.add(docKey);
      const names = new Set<string>();
      for (const container of workload.containers) {
        if (
          !container ||
          !identifier(container.name) ||
          names.has(container.name) ||
          (container.ports !== undefined &&
            (!Array.isArray(container.ports) ||
              container.ports.length > LIMIT ||
              container.ports.some(
                (port: { readonly name?: string; readonly containerPort: number }) =>
                  !port ||
                  !Number.isSafeInteger(port.containerPort) ||
                  port.containerPort < 1 ||
                  port.containerPort > 65535 ||
                  (port.name !== undefined && !identifier(port.name)),
              )))
        )
          throw new Error('invalid normalized input');
        names.add(container.name);
      }
    }
  }

  const entries: Entry[] = [];
  for (const template of render.templates)
    for (const document of template.documents) {
      const workload = document.workload;
      for (const container of workload.containers)
        for (const [probeKind, property] of probeKinds) {
          const probe = container[property];
          if (probe === undefined) continue;
          if (!probe || typeof probe !== 'object' || Array.isArray(probe))
            throw new Error('invalid normalized input');
          const record = probe as Record<string, unknown>;
          const http = record.httpGet;
          const tcp = record.tcpSocket;
          if (http === undefined && tcp === undefined) continue;
          if (
            (http !== undefined && (!http || typeof http !== 'object' || Array.isArray(http))) ||
            (tcp !== undefined && (!tcp || typeof tcp !== 'object' || Array.isArray(tcp)))
          )
            throw new Error('invalid normalized input');
          // A normalized probe with multiple handlers is not a supported HTTP/TCP probe.
          if (http !== undefined && tcp !== undefined) continue;
          const protocol = http !== undefined ? 'http' : 'tcp';
          const target = ((http ?? tcp) as Record<string, unknown>).port;
          if (target === undefined || typeof target === 'number') continue;
          if (!identifier(target)) throw new Error('invalid normalized input');
          const matches = container.ports?.filter((port) => port.name === target) ?? [];
          const status: PortStatus =
            container.ports === undefined
              ? 'missing'
              : matches.length === 0
                ? 'unknown'
                : matches.length > 1
                  ? 'ambiguous'
                  : 'resolved';
          const identity = [
            workload.kind,
            workload.namespace ?? '',
            workload.name,
            container.name,
            probeKind,
            protocol,
            target,
          ];
          entries.push({
            key: JSON.stringify(identity),
            templatePath: template.path,
            documentIndex: document.documentIndex,
            workload: {
              kind: workload.kind,
              name: workload.name,
              ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
            },
            container: container.name,
            probeKind,
            protocol,
            target,
            status,
            ...(status === 'resolved' ? { containerPort: matches[0]!.containerPort } : {}),
          });
        }
    }
  return entries;
}

/** Compares retained named HTTP/TCP probe targets between two normalized Helm renders. */
export function compareHelmProbeHandlerPorts(input: {
  readonly before: Render;
  readonly after: Render;
}) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !['complete', 'incomplete', 'failed'].includes(input.before.completeness) ||
    !['complete', 'incomplete', 'failed'].includes(input.after.completeness) ||
    !Array.isArray(input.before.templates) ||
    !Array.isArray(input.after.templates)
  )
    throw new Error('invalid normalized input');
  const before = collect(input.before);
  const after = collect(input.after);
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    const diagnostics = (['before', 'after'] as const).flatMap((side) => {
      const completeness = input[side].completeness;
      return completeness === 'complete'
        ? []
        : [{ code: 'render-unavailable' as const, side, completeness }];
    });
    return { findings: [], diagnostics, evidenceCeiling: 'static_tool' as const };
  }
  const group = (entries: Entry[]) => {
    const map = new Map<string, Entry[]>();
    for (const entry of entries) map.set(entry.key, [...(map.get(entry.key) ?? []), entry]);
    return map;
  };
  const oldByKey = group(before);
  const newByKey = group(after);
  const findings = [];
  for (const [key, oldEntries] of oldByKey) {
    const newEntries = newByKey.get(key);
    if (!newEntries) continue;
    if (oldEntries.length !== 1 || newEntries.length !== 1) continue;
    const old = oldEntries[0]!;
    const current = newEntries[0]!;
    const base = {
      workload: old.workload,
      container: old.container,
      probeKind: old.probeKind,
      protocol: old.protocol,
      target: old.target,
      before: { templatePath: old.templatePath, documentIndex: old.documentIndex },
      after: { templatePath: current.templatePath, documentIndex: current.documentIndex },
      evidenceLevel: 'static_tool' as const,
    };
    if (old.status !== 'resolved' || current.status !== 'resolved') {
      findings.push({
        ...base,
        code: 'probe-port-unresolved' as const,
        beforeStatus: old.status,
        afterStatus: current.status,
      });
    } else if (old.containerPort !== current.containerPort) {
      findings.push({
        ...base,
        code: 'probe-port-retargeted' as const,
        beforePort: old.containerPort!,
        afterPort: current.containerPort!,
      });
    }
  }
  findings.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return { findings, diagnostics: [], evidenceCeiling: 'static_tool' as const };
}
