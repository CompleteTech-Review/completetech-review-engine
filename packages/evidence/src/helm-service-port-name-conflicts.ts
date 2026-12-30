import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

interface ServiceDeclaration {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly ports: readonly { readonly name?: string }[];
  readonly origin?: 'rendered' | 'external';
}

/** Checks normalized rendered Service ports without resolving pod targets or ingress backends. */
export function reviewHelmServicePortNameConflicts(input: {
  readonly inventory: HelmRenderInventory;
  readonly effectiveNamespace: string;
  readonly services: readonly ServiceDeclaration[];
}) {
  if (
    !input ||
    !input.inventory ||
    !identifier(input.effectiveNamespace) ||
    !Array.isArray(input.services) ||
    input.services.length > LIMIT ||
    !Array.isArray(input.inventory.resources) ||
    input.inventory.resources.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const bySource = new Map<string, Resource>();
  const identities = new Set<string>();
  for (const resource of input.inventory.resources) {
    const identity = JSON.stringify([
      resource.apiVersion,
      resource.kind,
      resource.name,
      resource.namespace ?? null,
    ]);
    if (identities.has(identity)) throw new Error('invalid normalized input');
    identities.add(identity);
    const source = sourceKey(resource.source.templatePath, resource.source.documentIndex);
    if (bySource.has(source)) throw new Error('invalid normalized input');
    bySource.set(source, resource);
  }

  const seen = new Set<string>();
  const findings: {
    code: 'duplicate-port-name' | 'missing-port-name';
    service: { name: string; namespace: string };
    templatePath: string;
    documentIndex: number;
    portName?: string;
    portPositions: number[];
    evidenceLevel: 'static_tool';
  }[] = [];
  const diagnostics: {
    code:
      | 'render-unavailable'
      | 'external-service'
      | 'unsupported-resource-version'
      | 'incomplete-service-declaration';
    templatePath?: string;
    documentIndex?: number;
    serviceName?: string;
    evidenceLevel: 'static_tool';
  }[] = [];

  if (input.inventory.completeness !== 'complete') {
    return {
      chart: input.inventory.chart,
      renderRevision: input.inventory.renderRevision,
      status: 'inconclusive' as const,
      findings,
      diagnostics: [{ code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const }],
      validationDiagnostics: input.inventory.diagnostics,
      evidenceCeiling: 'static_tool' as const,
    };
  }

  for (const declaration of input.services) {
    if (
      !declaration ||
      typeof declaration.templatePath !== 'string' ||
      declaration.templatePath.length > 512 ||
      !Number.isSafeInteger(declaration.documentIndex) ||
      declaration.documentIndex < 0 ||
      !Array.isArray(declaration.ports) ||
      declaration.ports.length > LIMIT ||
      (declaration.origin !== undefined && !['rendered', 'external'].includes(declaration.origin))
    )
      throw new Error('invalid normalized input');
    const key = sourceKey(declaration.templatePath, declaration.documentIndex);
    if (seen.has(key)) throw new Error('invalid normalized input');
    seen.add(key);
    const resource = bySource.get(key);
    if (declaration.origin === 'external') {
      diagnostics.push({
        code: 'external-service',
        templatePath: declaration.templatePath,
        documentIndex: declaration.documentIndex,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (!resource || resource.kind !== 'Service') throw new Error('invalid normalized input');
    if (resource.apiVersion !== 'v1') {
      diagnostics.push({
        code: 'unsupported-resource-version',
        templatePath: declaration.templatePath,
        documentIndex: declaration.documentIndex,
        serviceName: resource.name,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const ports = declaration.ports as readonly { readonly name?: string }[];
    if (ports.some((port) => !port || (port.name !== undefined && !identifier(port.name))))
      throw new Error('invalid normalized input');
    const positions = new Map<string, number[]>();
    ports.forEach((port, position) => {
      if (port.name === undefined) return;
      const found = positions.get(port.name) ?? [];
      found.push(position);
      positions.set(port.name, found);
    });
    const base = {
      service: { name: resource.name, namespace: resource.namespace ?? input.effectiveNamespace },
      templatePath: resource.source.templatePath,
      documentIndex: resource.source.documentIndex,
      evidenceLevel: 'static_tool' as const,
    };
    for (const [portName, portPositions] of positions) {
      if (portPositions.length > 1)
        findings.push({ code: 'duplicate-port-name', ...base, portName, portPositions });
    }
    if (ports.length > 1) {
      const unnamed = ports.flatMap((port, position) =>
        port.name === undefined ? [position] : [],
      );
      if (unnamed.length > 0)
        findings.push({ code: 'missing-port-name', ...base, portPositions: unnamed });
    }
  }

  for (const resource of input.inventory.resources) {
    if (
      resource.kind === 'Service' &&
      !seen.has(sourceKey(resource.source.templatePath, resource.source.documentIndex))
    )
      diagnostics.push({
        code: 'incomplete-service-declaration',
        templatePath: resource.source.templatePath,
        documentIndex: resource.source.documentIndex,
        serviceName: resource.name,
        evidenceLevel: 'static_tool',
      });
  }

  findings.sort(
    (a, b) =>
      compare(a.templatePath, b.templatePath) ||
      a.documentIndex - b.documentIndex ||
      compare(a.code, b.code) ||
      compare(a.portName ?? '', b.portName ?? ''),
  );
  diagnostics.sort(
    (a, b) =>
      compare(a.templatePath ?? '', b.templatePath ?? '') ||
      (a.documentIndex ?? -1) - (b.documentIndex ?? -1) ||
      compare(a.code, b.code),
  );
  return {
    chart: input.inventory.chart,
    renderRevision: input.inventory.renderRevision,
    status: diagnostics.length === 0 ? ('complete' as const) : ('inconclusive' as const),
    findings,
    diagnostics,
    validationDiagnostics: input.inventory.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}
