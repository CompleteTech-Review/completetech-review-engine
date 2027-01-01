import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_SERVICE_APP_PROTOCOL_LIMIT = 10_000;

export type HelmServiceTransportProtocol = 'TCP' | 'UDP' | 'SCTP';
export type HelmServicePortMatchMode = 'name' | 'single-port';

export interface HelmServiceAppProtocolPort {
  readonly name?: string;
  readonly port: number;
  readonly targetPort?: number | string;
  readonly protocol?: HelmServiceTransportProtocol;
  readonly appProtocol?: string;
}

export interface HelmServiceAppProtocolDocument {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly ports?: readonly HelmServiceAppProtocolPort[];
}

export interface HelmServiceAppProtocolTemplate {
  readonly path: string;
  readonly documents: readonly HelmServiceAppProtocolDocument[];
}

export interface HelmServiceAppProtocolRenderRevision {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmServiceAppProtocolTemplate[];
}

export interface HelmServiceTemplateSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmServiceIdentity {
  readonly apiVersion: 'v1';
  readonly kind: 'Service';
  readonly name: string;
  readonly namespace?: string;
}

interface HelmServiceAppProtocolFindingBase {
  readonly service: HelmServiceIdentity;
  readonly port: number;
  readonly beforePort: number;
  readonly portName?: string;
  readonly portMatch: HelmServicePortMatchMode;
  readonly protocol: HelmServiceTransportProtocol;
  readonly protocolDefaulted: {
    readonly before: boolean;
    readonly after: boolean;
  };
  readonly targetPort: number | string;
  readonly targetPortDefaulted: {
    readonly before: boolean;
    readonly after: boolean;
  };
  readonly beforeAppProtocol: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly beforeSource: HelmServiceTemplateSource;
  readonly afterSource: HelmServiceTemplateSource;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmServiceAppProtocolRemovedFinding extends HelmServiceAppProtocolFindingBase {
  readonly code: 'service-port-app-protocol-removed';
}

export interface HelmServiceAppProtocolReplacedFinding extends HelmServiceAppProtocolFindingBase {
  readonly code: 'service-port-app-protocol-replaced';
  readonly afterAppProtocol: string;
}

export type HelmServiceAppProtocolDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly side: 'before' | 'after';
      readonly completeness: 'incomplete' | 'failed';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'duplicate-service-identity';
      readonly side: 'before' | 'after';
      readonly service: HelmServiceIdentity;
      readonly sources: readonly HelmServiceTemplateSource[];
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'duplicate-port-identity';
      readonly side: 'before' | 'after';
      readonly service: HelmServiceIdentity;
      readonly portName: string;
      readonly ports: readonly number[];
      readonly source: HelmServiceTemplateSource;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unsupported-unnamed-port';
      readonly side: 'before' | 'after';
      readonly service: HelmServiceIdentity;
      readonly ports: readonly number[];
      readonly source: HelmServiceTemplateSource;
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmServiceAppProtocolDriftResult {
  readonly schemaVersion: 'helm-service-app-protocol-drift/v1';
  readonly status: 'complete' | 'inconclusive';
  readonly chart: {
    readonly name: string;
    readonly beforeVersion: string;
    readonly afterVersion: string;
  };
  readonly renderRevision: {
    readonly before: string;
    readonly after: string;
  };
  readonly removed: readonly HelmServiceAppProtocolRemovedFinding[];
  readonly replaced: readonly HelmServiceAppProtocolReplacedFinding[];
  readonly diagnostics: readonly HelmServiceAppProtocolDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

interface NormalizedServicePort {
  readonly name?: string;
  readonly port: number;
  readonly targetPort: number | string;
  readonly targetPortDefaulted: boolean;
  readonly protocol: HelmServiceTransportProtocol;
  readonly protocolDefaulted: boolean;
  readonly appProtocol?: string;
}

interface ParsedService {
  readonly serviceKey: string;
  readonly service: HelmServiceIdentity;
  readonly source: HelmServiceTemplateSource;
  readonly ports: readonly NormalizedServicePort[];
}

const INVALID_INPUT = 'invalid normalized input';
const TRANSPORT_PROTOCOLS = new Set<HelmServiceTransportProtocol>(['TCP', 'UDP', 'SCTP']);

const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCompleteness = (value: unknown): value is HelmRenderCompleteness =>
  value === 'complete' || value === 'incomplete' || value === 'failed';

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const validPortNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 65535;

const validTransportProtocol = (value: unknown): value is HelmServiceTransportProtocol =>
  typeof value === 'string' && TRANSPORT_PROTOCOLS.has(value as HelmServiceTransportProtocol);

const validAppProtocol = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length >= 1 &&
  value.length <= 317 &&
  /^[A-Za-z0-9](?:[A-Za-z0-9_.:/-]*[A-Za-z0-9])?$/.test(value) &&
  !value.includes('//') &&
  value.indexOf('/') === value.lastIndexOf('/');

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareSources = (a: HelmServiceTemplateSource, b: HelmServiceTemplateSource): number =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const compareServices = (a: HelmServiceIdentity, b: HelmServiceIdentity): number =>
  (a.namespace === undefined ? 0 : 1) - (b.namespace === undefined ? 0 : 1) ||
  compareStrings(a.namespace ?? '', b.namespace ?? '') ||
  compareStrings(a.name, b.name);

const compareFindings = (
  a: HelmServiceAppProtocolFindingBase,
  b: HelmServiceAppProtocolFindingBase,
): number =>
  compareServices(a.service, b.service) ||
  (a.portName === undefined ? 0 : 1) - (b.portName === undefined ? 0 : 1) ||
  compareStrings(a.portName ?? '', b.portName ?? '') ||
  a.port - b.port ||
  a.beforePort - b.beforePort ||
  compareSources(a.afterSource, b.afterSource);

const compareDiagnostics = (
  a: HelmServiceAppProtocolDiagnostic,
  b: HelmServiceAppProtocolDiagnostic,
): number => {
  const byCode = compareStrings(a.code, b.code);
  if (byCode !== 0) return byCode;
  const bySide = compareStrings(a.side, b.side);
  if (bySide !== 0) return bySide;
  if (a.code === 'render-unavailable' || b.code === 'render-unavailable') return 0;
  const byService = compareServices(a.service, b.service);
  if (byService !== 0) return byService;
  if (a.code === 'duplicate-port-identity' && b.code === 'duplicate-port-identity') {
    return compareStrings(a.portName, b.portName) || compareSources(a.source, b.source);
  }
  if (a.code === 'unsupported-unnamed-port' && b.code === 'unsupported-unnamed-port') {
    return compareSources(a.source, b.source);
  }
  return 0;
};

const serviceKeyOf = (service: { readonly namespace?: string; readonly name: string }): string =>
  JSON.stringify([service.namespace ?? null, service.name]);

function collectRevision(revision: HelmServiceAppProtocolRenderRevision): {
  readonly services: ReadonlyMap<string, readonly ParsedService[]>;
} {
  if (
    !isPlainObject(revision) ||
    !isPlainObject(revision.chart) ||
    !identifier(revision.chart.name) ||
    !identifier(revision.chart.version) ||
    !identifier(revision.renderRevision) ||
    !isCompleteness(revision.completeness) ||
    !Array.isArray(revision.templates) ||
    revision.templates.length > HELM_SERVICE_APP_PROTOCOL_LIMIT
  ) {
    fail();
  }

  let documentCount = 0;
  let portCount = 0;
  const seenSources = new Set<string>();
  const services = new Map<string, ParsedService[]>();

  for (const template of revision.templates) {
    if (
      !isPlainObject(template) ||
      !pathValid(template.path) ||
      !Array.isArray(template.documents)
    ) {
      fail();
    }
    documentCount += template.documents.length;
    if (documentCount > HELM_SERVICE_APP_PROTOCOL_LIMIT) fail();

    for (const document of template.documents) {
      if (
        !isPlainObject(document) ||
        typeof document.documentIndex !== 'number' ||
        !Number.isSafeInteger(document.documentIndex) ||
        document.documentIndex < 0 ||
        !identifier(document.apiVersion) ||
        !identifier(document.kind) ||
        !identifier(document.name) ||
        (document.namespace !== undefined && !identifier(document.namespace))
      ) {
        fail();
      }

      const sourceKey = JSON.stringify([template.path, document.documentIndex]);
      if (seenSources.has(sourceKey)) fail();
      seenSources.add(sourceKey);

      if (document.apiVersion !== 'v1' || document.kind !== 'Service') continue;

      if (document.ports !== undefined && !Array.isArray(document.ports)) fail();
      const rawPorts = document.ports ?? [];
      portCount += rawPorts.length;
      if (portCount > HELM_SERVICE_APP_PROTOCOL_LIMIT) fail();

      const ports: NormalizedServicePort[] = [];
      for (const rawPort of rawPorts) {
        if (
          !isPlainObject(rawPort) ||
          !validPortNumber(rawPort.port) ||
          (rawPort.name !== undefined && !identifier(rawPort.name)) ||
          (rawPort.targetPort !== undefined &&
            !validPortNumber(rawPort.targetPort) &&
            !identifier(rawPort.targetPort)) ||
          (rawPort.protocol !== undefined && !validTransportProtocol(rawPort.protocol)) ||
          (rawPort.appProtocol !== undefined && !validAppProtocol(rawPort.appProtocol))
        ) {
          fail();
        }

        const protocolDefaulted = rawPort.protocol === undefined;
        const targetPortDefaulted = rawPort.targetPort === undefined;
        ports.push({
          ...(rawPort.name !== undefined ? { name: rawPort.name } : {}),
          port: rawPort.port,
          targetPort: rawPort.targetPort ?? rawPort.port,
          targetPortDefaulted,
          protocol: rawPort.protocol ?? 'TCP',
          protocolDefaulted,
          ...(rawPort.appProtocol !== undefined ? { appProtocol: rawPort.appProtocol } : {}),
        });
      }

      const service: HelmServiceIdentity = {
        apiVersion: 'v1',
        kind: 'Service',
        name: document.name,
        ...(document.namespace !== undefined ? { namespace: document.namespace } : {}),
      };
      const serviceKey = serviceKeyOf(service);
      const parsed: ParsedService = {
        serviceKey,
        service,
        source: { templatePath: template.path, documentIndex: document.documentIndex },
        ports,
      };
      const list = services.get(serviceKey);
      if (list) {
        list.push(parsed);
      } else {
        services.set(serviceKey, [parsed]);
      }
    }
  }

  return { services };
}

function indexServicePorts(
  entry: ParsedService,
  side: 'before' | 'after',
  diagnostics: HelmServiceAppProtocolDiagnostic[],
): {
  readonly namedPorts: ReadonlyMap<string, NormalizedServicePort>;
  readonly duplicateNames: ReadonlySet<string>;
} {
  const byName = new Map<string, NormalizedServicePort[]>();
  const unnamedPorts: number[] = [];

  for (const port of entry.ports) {
    if (port.name === undefined) {
      unnamedPorts.push(port.port);
      continue;
    }
    const list = byName.get(port.name);
    if (list) {
      list.push(port);
    } else {
      byName.set(port.name, [port]);
    }
  }

  const namedPorts = new Map<string, NormalizedServicePort>();
  const duplicateNames = new Set<string>();
  for (const [portName, list] of byName) {
    if (list.length > 1) {
      duplicateNames.add(portName);
      diagnostics.push({
        code: 'duplicate-port-identity',
        side,
        service: entry.service,
        portName,
        ports: list.map((p) => p.port).sort((a, b) => a - b),
        source: entry.source,
        evidenceLevel: 'static_tool',
      });
    } else {
      namedPorts.set(portName, list[0]!);
    }
  }

  if (entry.ports.length > 1 && unnamedPorts.length > 0) {
    diagnostics.push({
      code: 'unsupported-unnamed-port',
      side,
      service: entry.service,
      ports: unnamedPorts.sort((a, b) => a - b),
      source: entry.source,
      evidenceLevel: 'static_tool',
    });
  }

  return { namedPorts, duplicateNames };
}

function recordAppProtocolDrift(params: {
  readonly service: HelmServiceIdentity;
  readonly beforeSource: HelmServiceTemplateSource;
  readonly afterSource: HelmServiceTemplateSource;
  readonly beforePort: NormalizedServicePort;
  readonly afterPort: NormalizedServicePort;
  readonly portMatch: HelmServicePortMatchMode;
  readonly removed: HelmServiceAppProtocolRemovedFinding[];
  readonly replaced: HelmServiceAppProtocolReplacedFinding[];
}): void {
  const { beforePort, afterPort } = params;

  // Transport protocol matching is strictly separate from application protocol hints.
  if (beforePort.protocol !== afterPort.protocol) return;
  if (beforePort.targetPort !== afterPort.targetPort) return;

  // Only lost (removed) or changed (replaced) appProtocol hints are reported.
  if (beforePort.appProtocol === undefined) return;
  if (beforePort.appProtocol === afterPort.appProtocol) return;

  const base: HelmServiceAppProtocolFindingBase = {
    service: params.service,
    port: afterPort.port,
    beforePort: beforePort.port,
    ...(afterPort.name !== undefined ? { portName: afterPort.name } : {}),
    portMatch: params.portMatch,
    protocol: afterPort.protocol,
    protocolDefaulted: {
      before: beforePort.protocolDefaulted,
      after: afterPort.protocolDefaulted,
    },
    targetPort: afterPort.targetPort,
    targetPortDefaulted: {
      before: beforePort.targetPortDefaulted,
      after: afterPort.targetPortDefaulted,
    },
    beforeAppProtocol: beforePort.appProtocol,
    templatePath: params.afterSource.templatePath,
    documentIndex: params.afterSource.documentIndex,
    beforeSource: params.beforeSource,
    afterSource: params.afterSource,
    evidenceLevel: 'static_tool',
  };

  if (afterPort.appProtocol === undefined) {
    params.removed.push({
      code: 'service-port-app-protocol-removed',
      ...base,
    });
  } else {
    params.replaced.push({
      code: 'service-port-app-protocol-replaced',
      ...base,
      afterAppProtocol: afterPort.appProtocol,
    });
  }
}

/**
 * Compares rendered `v1` Service ports across two caller-normalized Helm renders
 * to detect lost or replaced `appProtocol` hints when transport `protocol` and
 * effective `targetPort` stay stable. Does not infer runtime client behavior or
 * require Kubernetes access.
 */
export function compareHelmServiceAppProtocolDrift(input: {
  readonly before: HelmServiceAppProtocolRenderRevision;
  readonly after: HelmServiceAppProtocolRenderRevision;
}): HelmServiceAppProtocolDriftResult {
  if (!isPlainObject(input) || !input.before || !input.after) fail();

  const before = collectRevision(input.before);
  const after = collectRevision(input.after);

  if (input.before.chart.name !== input.after.chart.name) fail();

  const metadata = {
    schemaVersion: 'helm-service-app-protocol-drift/v1' as const,
    chart: {
      name: input.before.chart.name,
      beforeVersion: input.before.chart.version,
      afterVersion: input.after.chart.version,
    },
    renderRevision: {
      before: input.before.renderRevision,
      after: input.after.renderRevision,
    },
    evidenceCeiling: 'static_tool' as const,
  };

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    const diagnostics: HelmServiceAppProtocolDiagnostic[] = [];
    for (const [side, rev] of [
      ['before', input.before],
      ['after', input.after],
    ] as const) {
      if (rev.completeness !== 'complete') {
        diagnostics.push({
          code: 'render-unavailable',
          side,
          completeness: rev.completeness,
          evidenceLevel: 'static_tool',
        });
      }
    }
    diagnostics.sort(compareDiagnostics);
    return {
      ...metadata,
      status: 'inconclusive',
      removed: [],
      replaced: [],
      diagnostics,
    };
  }

  const diagnostics: HelmServiceAppProtocolDiagnostic[] = [];
  const ambiguousServices = new Set<string>();

  for (const [side, revisionServices] of [
    ['before', before.services],
    ['after', after.services],
  ] as const) {
    for (const [serviceKey, entries] of revisionServices) {
      if (entries.length > 1) {
        ambiguousServices.add(serviceKey);
        diagnostics.push({
          code: 'duplicate-service-identity',
          side,
          service: entries[0]!.service,
          sources: entries.map((entry) => entry.source).sort(compareSources),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  const beforeIndexedPorts = new Map<string, ReturnType<typeof indexServicePorts>>();
  const afterIndexedPorts = new Map<string, ReturnType<typeof indexServicePorts>>();

  for (const [serviceKey, entries] of before.services) {
    if (ambiguousServices.has(serviceKey)) continue;
    beforeIndexedPorts.set(serviceKey, indexServicePorts(entries[0]!, 'before', diagnostics));
  }
  for (const [serviceKey, entries] of after.services) {
    if (ambiguousServices.has(serviceKey)) continue;
    afterIndexedPorts.set(serviceKey, indexServicePorts(entries[0]!, 'after', diagnostics));
  }

  const removed: HelmServiceAppProtocolRemovedFinding[] = [];
  const replaced: HelmServiceAppProtocolReplacedFinding[] = [];

  for (const [serviceKey, beforeEntries] of before.services) {
    const afterEntries = after.services.get(serviceKey);
    if (!afterEntries || ambiguousServices.has(serviceKey)) continue;

    const beforeService = beforeEntries[0]!;
    const afterService = afterEntries[0]!;
    const beforePorts = beforeIndexedPorts.get(serviceKey)!;
    const afterPorts = afterIndexedPorts.get(serviceKey)!;

    // 1. Match ports by unambiguous explicit port name.
    for (const [portName, beforePort] of beforePorts.namedPorts) {
      if (beforePorts.duplicateNames.has(portName) || afterPorts.duplicateNames.has(portName)) {
        continue;
      }
      const afterPort = afterPorts.namedPorts.get(portName);
      if (!afterPort) continue;

      recordAppProtocolDrift({
        service: afterService.service,
        beforeSource: beforeService.source,
        afterSource: afterService.source,
        beforePort,
        afterPort,
        portMatch: 'name',
        removed,
        replaced,
      });
    }

    // 2. Match supported single-port unnamed identity when both revisions declare
    //    exactly one unnamed port with the same Service port number.
    if (beforeService.ports.length === 1 && afterService.ports.length === 1) {
      const beforeOnly = beforeService.ports[0]!;
      const afterOnly = afterService.ports[0]!;
      if (
        beforeOnly.name === undefined &&
        afterOnly.name === undefined &&
        beforeOnly.port === afterOnly.port
      ) {
        recordAppProtocolDrift({
          service: afterService.service,
          beforeSource: beforeService.source,
          afterSource: afterService.source,
          beforePort: beforeOnly,
          afterPort: afterOnly,
          portMatch: 'single-port',
          removed,
          replaced,
        });
      }
    }
  }

  removed.sort(compareFindings);
  replaced.sort(compareFindings);
  diagnostics.sort(compareDiagnostics);

  return {
    ...metadata,
    status: 'complete',
    removed,
    replaced,
    diagnostics,
  };
}
