export const HELM_PORT_PROTOCOL_LIMIT = 10_000;

export interface HelmPortProtocolDeclaration {
  readonly name: string;
  readonly containerPort: number;
  readonly protocol?: 'TCP' | 'UDP';
}

export interface HelmPortProtocolDocument {
  readonly documentIndex: number;
  readonly workload: {
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly containers: readonly {
      readonly name: string;
      readonly ports: readonly HelmPortProtocolDeclaration[];
    }[];
  };
}

export interface HelmPortProtocolRender {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly templates: readonly {
    readonly path: string;
    readonly documents: readonly HelmPortProtocolDocument[];
  }[];
}

const INVALID_INPUT = 'invalid normalized input';
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

interface PortEntry {
  readonly workloadKey: string;
  readonly workload: { readonly kind: string; readonly name: string; readonly namespace?: string };
  readonly container: string;
  readonly portName: string;
  readonly containerPort: number;
  readonly protocol: 'TCP' | 'UDP';
}

function collect(render: HelmPortProtocolRender, side: 'before' | 'after') {
  if (
    !render ||
    !['complete', 'incomplete', 'failed'].includes(render.completeness) ||
    !Array.isArray(render.templates) ||
    render.templates.length > HELM_PORT_PROTOCOL_LIMIT
  )
    fail();

  let documentCount = 0;
  let containerCount = 0;
  let portCount = 0;
  const documentKeys = new Set<string>();
  const workloads = new Map<string, PortEntry[]>();
  const workloadLocations = new Map<string, string>();
  const duplicateWorkloads = new Set<string>();
  for (const template of render.templates) {
    if (!template || !pathValid(template.path) || !Array.isArray(template.documents)) fail();
    documentCount += template.documents.length;
    if (documentCount > HELM_PORT_PROTOCOL_LIMIT) fail();
    for (const document of template.documents) {
      const workload = document?.workload;
      if (
        !document ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !workload ||
        !identifier(workload.kind) ||
        !identifier(workload.name) ||
        (workload.namespace !== undefined && !identifier(workload.namespace)) ||
        !Array.isArray(workload.containers) ||
        workload.containers.length > HELM_PORT_PROTOCOL_LIMIT
      )
        fail();
      const documentKey = JSON.stringify([template.path, document.documentIndex]);
      if (documentKeys.has(documentKey)) fail();
      documentKeys.add(documentKey);
      const workloadKey = JSON.stringify([
        workload.namespace ?? null,
        workload.kind,
        workload.name,
      ]);
      const location = JSON.stringify([template.path, document.documentIndex]);
      const previousLocation = workloadLocations.get(workloadKey);
      if (previousLocation !== undefined && previousLocation !== location)
        duplicateWorkloads.add(workloadKey);
      workloadLocations.set(workloadKey, location);
      const entries = workloads.get(workloadKey) ?? [];
      const containerNames = new Set<string>();
      for (const container of workload.containers) {
        if (
          !container ||
          !identifier(container.name) ||
          containerNames.has(container.name) ||
          !Array.isArray(container.ports) ||
          container.ports.length > HELM_PORT_PROTOCOL_LIMIT
        )
          fail();
        containerNames.add(container.name);
        containerCount += 1;
        portCount += container.ports.length;
        if (containerCount > HELM_PORT_PROTOCOL_LIMIT || portCount > HELM_PORT_PROTOCOL_LIMIT)
          fail();
        for (const port of container.ports) {
          if (
            !port ||
            !identifier(port.name) ||
            !Number.isSafeInteger(port.containerPort) ||
            port.containerPort < 1 ||
            port.containerPort > 65535 ||
            (port.protocol !== undefined && port.protocol !== 'TCP' && port.protocol !== 'UDP')
          )
            fail();
          entries.push({
            workloadKey,
            workload: {
              kind: workload.kind,
              name: workload.name,
              ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
            },
            container: container.name,
            portName: port.name,
            containerPort: port.containerPort,
            protocol: port.protocol ?? 'TCP',
          });
        }
      }
      workloads.set(workloadKey, entries);
    }
  }
  return { workloads, duplicateWorkloads, side };
}

/** Compares effective protocols for named ports in caller-normalized rendered workload declarations. */
export function compareHelmContainerPortProtocols(input: {
  readonly before: HelmPortProtocolRender;
  readonly after: HelmPortProtocolRender;
}) {
  if (!input?.before || !input?.after) fail();
  const before = collect(input.before, 'before');
  const after = collect(input.after, 'after');
  const complete =
    input.before.completeness === 'complete' && input.after.completeness === 'complete';
  const diagnostics: Array<Record<string, unknown>> = [];
  if (!complete) {
    for (const [side, render] of [
      ['before', input.before],
      ['after', input.after],
    ] as const) {
      if (render.completeness !== 'complete')
        diagnostics.push({ code: 'render-unavailable', side, completeness: render.completeness });
    }
    return {
      status: 'inconclusive' as const,
      findings: [],
      diagnostics,
      evidenceCeiling: 'static_tool' as const,
    };
  }

  for (const [side, inventory] of [
    ['before', before],
    ['after', after],
  ] as const) {
    for (const workloadKey of inventory.duplicateWorkloads) {
      diagnostics.push({ code: 'ambiguous-workload', side, workloadKey });
    }
  }
  const ambiguousWorkloads = new Set([...before.duplicateWorkloads, ...after.duplicateWorkloads]);
  const index = (entries: readonly PortEntry[]) => {
    const result = new Map<string, PortEntry>();
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const key = JSON.stringify([entry.container, entry.portName]);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      result.set(key, entry);
    }
    return { result, counts };
  };
  const beforeIndex = new Map<string, ReturnType<typeof index>>();
  const afterIndex = new Map<string, ReturnType<typeof index>>();
  for (const [workloadKey, entries] of before.workloads)
    beforeIndex.set(workloadKey, index(entries));
  for (const [workloadKey, entries] of after.workloads) afterIndex.set(workloadKey, index(entries));

  const ambiguousPortKeys = new Set<string>();
  for (const [side, indexes] of [
    ['before', beforeIndex],
    ['after', afterIndex],
  ] as const) {
    for (const [workloadKey, indexed] of indexes) {
      for (const [key, count] of indexed.counts) {
        if (count > 1) {
          const [container, portName] = JSON.parse(key) as [string, string];
          diagnostics.push({ code: 'ambiguous-port-name', side, workloadKey, container, portName });
          ambiguousPortKeys.add(JSON.stringify([workloadKey, key]));
        }
      }
    }
  }

  const findings = [];
  for (const [workloadKey, prior] of beforeIndex) {
    const current = afterIndex.get(workloadKey);
    if (!current || ambiguousWorkloads.has(workloadKey)) continue;
    for (const [key, from] of prior.result) {
      const to = current.result.get(key);
      if (!to || ambiguousPortKeys.has(JSON.stringify([workloadKey, key]))) continue;
      if (from.protocol === to.protocol && from.containerPort === to.containerPort) continue;
      findings.push({
        workload: from.workload,
        container: from.container,
        portName: from.portName,
        fromPort: from.containerPort,
        toPort: to.containerPort,
        fromProtocol: from.protocol,
        toProtocol: to.protocol,
        evidenceLevel: 'static_tool' as const,
      });
    }
  }
  findings.sort(
    (a, b) =>
      compareStrings(a.workload.namespace ?? '', b.workload.namespace ?? '') ||
      compareStrings(a.workload.kind, b.workload.kind) ||
      compareStrings(a.workload.name, b.workload.name) ||
      compareStrings(a.container, b.container) ||
      compareStrings(a.portName, b.portName),
  );
  diagnostics.sort(
    (a, b) =>
      compareStrings(String(a.code), String(b.code)) ||
      compareStrings(String(a.side), String(b.side)) ||
      compareStrings(String(a.workloadKey ?? ''), String(b.workloadKey ?? '')) ||
      compareStrings(String(a.container ?? ''), String(b.container ?? '')) ||
      compareStrings(String(a.portName ?? ''), String(b.portName ?? '')),
  );
  return {
    status: 'complete' as const,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}
