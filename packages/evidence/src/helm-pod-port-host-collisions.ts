import { projectHelmRenderInventory } from './helm-render-inventory.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];

export type HelmPodHostPortProtocol = 'TCP' | 'UDP' | 'SCTP';

export interface HelmPodContainerPort {
  readonly containerPort?: number;
  readonly hostPort?: number;
  readonly protocol?: string;
  readonly hostIP?: string;
}

export interface HelmPodRegularContainer {
  readonly name: string;
  readonly ports?: readonly HelmPodContainerPort[];
}

export interface HelmPodPortHostDocument {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly containers?: readonly HelmPodRegularContainer[];
}

export interface HelmPodPortHostReference {
  readonly container: string;
  readonly portIndex: number;
  readonly hostPort: number;
  readonly protocol: HelmPodHostPortProtocol;
  readonly hostIP: string;
  readonly hostIPSource: 'explicit' | 'omitted-wildcard';
}

export interface HelmPodPortHostCollision {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly workload: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  };
  readonly protocol: HelmPodHostPortProtocol;
  readonly hostPort: number;
  readonly overlapKind: 'exact-address' | 'wildcard-overlap';
  readonly first: HelmPodPortHostReference;
  readonly second: HelmPodPortHostReference;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmPodPortHostDiagnostic {
  readonly code:
    | 'render-unavailable'
    | 'missing-pod-document'
    | 'missing-containers'
    | 'unsupported-host-ip'
    | 'ambiguous-host-ip'
    | 'unsupported-protocol';
  readonly templatePath?: string;
  readonly documentIndex?: number;
  readonly container?: string;
  readonly portIndex?: number;
  readonly hostPort?: number;
  readonly value?: string;
  readonly evidenceLevel: 'static_tool' | null;
}

export interface HelmPodPortHostCollisionResult {
  readonly status: 'complete' | 'inconclusive';
  readonly chart: { readonly name: string; readonly version: string };
  readonly renderRevision: string;
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly collisions: readonly HelmPodPortHostCollision[];
  readonly diagnostics: readonly HelmPodPortHostDiagnostic[];
  readonly evidenceLevel: 'static_tool' | null;
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10_000;
const WILDCARD_IPV4 = '0.0.0.0';
const CANONICAL_IPV4 = /^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$/;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const docKey = (templatePath: string, documentIndex: number) =>
  JSON.stringify([templatePath, documentIndex]);

type NormalizedHostIP =
  | {
      readonly kind: 'ok';
      readonly hostIP: string;
      readonly isWildcard: boolean;
      readonly hostIPSource: 'explicit' | 'omitted-wildcard';
    }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'ambiguous' };

function normalizeHostIP(value: string | undefined): NormalizedHostIP {
  if (value === undefined) {
    return {
      kind: 'ok',
      hostIP: WILDCARD_IPV4,
      isWildcard: true,
      hostIPSource: 'omitted-wildcard',
    };
  }
  if (value === WILDCARD_IPV4) {
    return {
      kind: 'ok',
      hostIP: WILDCARD_IPV4,
      isWildcard: true,
      hostIPSource: 'explicit',
    };
  }
  if (value.includes(':')) {
    return { kind: 'unsupported' };
  }
  if (!CANONICAL_IPV4.test(value)) {
    return { kind: 'ambiguous' };
  }
  const octets = value.split('.');
  for (const octet of octets) {
    if (Number(octet) > 255) {
      return { kind: 'ambiguous' };
    }
  }
  return { kind: 'ok', hostIP: value, isWildcard: false, hostIPSource: 'explicit' };
}

function normalizeProtocol(value: string | undefined): HelmPodHostPortProtocol | undefined {
  if (value === undefined) return 'TCP';
  if (value === 'TCP' || value === 'UDP' || value === 'SCTP') return value;
  return undefined;
}

function validateDocuments(
  documents: readonly HelmPodPortHostDocument[],
): Map<string, HelmPodPortHostDocument> {
  if (!Array.isArray(documents) || documents.length > LIMIT) {
    throw new Error('invalid normalized input');
  }
  const map = new Map<string, HelmPodPortHostDocument>();
  let containerCount = 0;
  let portCount = 0;
  for (const document of documents) {
    if (
      !document ||
      typeof document !== 'object' ||
      !pathValid(document.templatePath) ||
      !Number.isSafeInteger(document.documentIndex) ||
      document.documentIndex < 0
    ) {
      throw new Error('invalid normalized input');
    }
    const key = docKey(document.templatePath, document.documentIndex);
    if (map.has(key)) throw new Error('invalid normalized input');
    if (document.containers !== undefined) {
      if (!Array.isArray(document.containers) || document.containers.length > LIMIT) {
        throw new Error('invalid normalized input');
      }
      containerCount += document.containers.length;
      if (containerCount > LIMIT) throw new Error('invalid normalized input');
      const containerNames = new Set<string>();
      for (const container of document.containers) {
        if (
          !container ||
          typeof container !== 'object' ||
          !identifier(container.name) ||
          containerNames.has(container.name)
        ) {
          throw new Error('invalid normalized input');
        }
        containerNames.add(container.name);
        if (container.ports !== undefined) {
          if (!Array.isArray(container.ports) || container.ports.length > LIMIT) {
            throw new Error('invalid normalized input');
          }
          portCount += container.ports.length;
          if (portCount > LIMIT) throw new Error('invalid normalized input');
          for (const port of container.ports) {
            if (!port || typeof port !== 'object' || Array.isArray(port)) {
              throw new Error('invalid normalized input');
            }
            if (
              port.hostPort !== undefined &&
              (!Number.isSafeInteger(port.hostPort) || port.hostPort < 0 || port.hostPort > 65535)
            ) {
              throw new Error('invalid normalized input');
            }
            if (
              port.containerPort !== undefined &&
              (!Number.isSafeInteger(port.containerPort) ||
                port.containerPort < 1 ||
                port.containerPort > 65535)
            ) {
              throw new Error('invalid normalized input');
            }
            if (
              port.protocol !== undefined &&
              (typeof port.protocol !== 'string' || port.protocol.length > 64)
            ) {
              throw new Error('invalid normalized input');
            }
            if (
              port.hostIP !== undefined &&
              (typeof port.hostIP !== 'string' || port.hostIP.length > 256)
            ) {
              throw new Error('invalid normalized input');
            }
          }
        }
      }
    }
    map.set(key, document);
  }
  return map;
}

interface ActiveBinding extends HelmPodPortHostReference {
  readonly isWildcard: boolean;
}

/**
 * Checks overlapping explicit nonzero hostPort requests among regular containers
 * within each rendered v1/Pod document without executing Helm or contacting a cluster.
 */
export function findHelmPodPortHostCollisions(input: {
  readonly inventory: InventoryInput;
  readonly documents: readonly HelmPodPortHostDocument[];
}): HelmPodPortHostCollisionResult {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  const documents = validateDocuments(input.documents);
  const projection = projectHelmRenderInventory(input.inventory);

  if (projection.completeness !== 'complete') {
    return {
      status: 'inconclusive',
      chart: projection.chart,
      renderRevision: projection.renderRevision,
      completeness: projection.completeness,
      collisions: [],
      diagnostics: [{ code: 'render-unavailable', evidenceLevel: null }],
      evidenceLevel: null,
      evidenceCeiling: 'static_tool',
    };
  }

  const pods = projection.resources
    .filter((resource) => resource.apiVersion === 'v1' && resource.kind === 'Pod')
    .sort(
      (left, right) =>
        compare(left.source.templatePath, right.source.templatePath) ||
        left.source.documentIndex - right.source.documentIndex,
    );

  const collisions: HelmPodPortHostCollision[] = [];
  const diagnostics: HelmPodPortHostDiagnostic[] = [];

  for (const pod of pods) {
    const { templatePath, documentIndex } = pod.source;
    const document = documents.get(docKey(templatePath, documentIndex));
    if (!document) {
      diagnostics.push({
        code: 'missing-pod-document',
        templatePath,
        documentIndex,
        evidenceLevel: null,
      });
      continue;
    }
    if (document.containers === undefined) {
      diagnostics.push({
        code: 'missing-containers',
        templatePath,
        documentIndex,
        evidenceLevel: null,
      });
      continue;
    }

    const active: ActiveBinding[] = [];
    const sortedContainers = [...document.containers].sort((left, right) =>
      compare(left.name, right.name),
    );
    for (const container of sortedContainers) {
      const ports = container.ports ?? [];
      for (let portIndex = 0; portIndex < ports.length; portIndex += 1) {
        const port = ports[portIndex]!;
        if (port.hostPort === undefined || port.hostPort === 0) continue;

        const protocol = normalizeProtocol(port.protocol);
        if (protocol === undefined) {
          diagnostics.push({
            code: 'unsupported-protocol',
            templatePath,
            documentIndex,
            container: container.name,
            portIndex,
            hostPort: port.hostPort,
            ...(port.protocol === undefined ? {} : { value: port.protocol }),
            evidenceLevel: null,
          });
          continue;
        }

        const hostIP = normalizeHostIP(port.hostIP);
        if (hostIP.kind !== 'ok') {
          diagnostics.push({
            code: hostIP.kind === 'unsupported' ? 'unsupported-host-ip' : 'ambiguous-host-ip',
            templatePath,
            documentIndex,
            container: container.name,
            portIndex,
            hostPort: port.hostPort,
            ...(port.hostIP === undefined ? {} : { value: port.hostIP }),
            evidenceLevel: null,
          });
          continue;
        }

        active.push({
          container: container.name,
          portIndex,
          hostPort: port.hostPort,
          protocol,
          hostIP: hostIP.hostIP,
          isWildcard: hostIP.isWildcard,
          hostIPSource: hostIP.hostIPSource,
        });
      }
    }

    const workload = {
      apiVersion: pod.apiVersion,
      kind: pod.kind,
      name: pod.name,
      ...(pod.namespace === undefined ? {} : { namespace: pod.namespace }),
    };

    for (let i = 0; i < active.length; i += 1) {
      for (let j = i + 1; j < active.length; j += 1) {
        const first = active[i]!;
        const second = active[j]!;
        if (first.protocol !== second.protocol || first.hostPort !== second.hostPort) continue;

        let overlapKind: 'exact-address' | 'wildcard-overlap' | undefined;
        if (first.hostIP === second.hostIP) {
          overlapKind = 'exact-address';
        } else if (first.isWildcard || second.isWildcard) {
          overlapKind = 'wildcard-overlap';
        }
        if (!overlapKind) continue;
        if (collisions.length >= LIMIT) throw new Error('invalid normalized input');

        collisions.push({
          templatePath,
          documentIndex,
          workload,
          protocol: first.protocol,
          hostPort: first.hostPort,
          overlapKind,
          first: {
            container: first.container,
            portIndex: first.portIndex,
            hostPort: first.hostPort,
            protocol: first.protocol,
            hostIP: first.hostIP,
            hostIPSource: first.hostIPSource,
          },
          second: {
            container: second.container,
            portIndex: second.portIndex,
            hostPort: second.hostPort,
            protocol: second.protocol,
            hostIP: second.hostIP,
            hostIPSource: second.hostIPSource,
          },
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort(
    (left, right) =>
      compare(left.code, right.code) ||
      compare(left.templatePath ?? '', right.templatePath ?? '') ||
      (left.documentIndex ?? -1) - (right.documentIndex ?? -1) ||
      compare(left.container ?? '', right.container ?? '') ||
      (left.portIndex ?? -1) - (right.portIndex ?? -1),
  );

  const hasInconclusive = diagnostics.length > 0;
  return {
    status: hasInconclusive ? 'inconclusive' : 'complete',
    chart: projection.chart,
    renderRevision: projection.renderRevision,
    completeness: projection.completeness,
    collisions,
    diagnostics,
    evidenceLevel: hasInconclusive ? null : 'static_tool',
    evidenceCeiling: 'static_tool',
  };
}
