import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];

export interface HelmStatefulClaimFinding {
  readonly code: 'missing-claim-template' | 'unused-claim-template' | 'ambiguous-claim-template';
  readonly evidenceLevel: 'static_tool';
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: {
    readonly apiVersion: string;
    readonly kind: 'StatefulSet';
    readonly name: string;
    readonly namespace?: string;
  };
  readonly claimName: string;
}

export interface HelmStatefulClaimDiagnostic {
  readonly code:
    | 'render-failed'
    | 'render-incomplete'
    | 'inventory-document-mismatch'
    | 'incomplete-pod-inventory'
    | 'claim-name-collides-with-volume';
  readonly evidenceLevel: 'static_tool';
  readonly templatePath?: string;
  readonly documentIndex?: number;
  readonly resource?: {
    readonly apiVersion: string;
    readonly kind: 'StatefulSet';
    readonly name: string;
    readonly namespace?: string;
  };
  readonly claimName?: string;
}

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (value: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
const asResource = (resource: Resource) => ({
  apiVersion: resource.apiVersion,
  kind: 'StatefulSet' as const,
  name: resource.name,
  ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
});
const key = (path: string, index: number) => JSON.stringify([path, index]);

/** Checks StatefulSet claim templates against consumers in the same rendered pod template. */
export function inspectHelmStatefulClaimMounts(input: {
  readonly inventory: Inventory;
  readonly templates: readonly { readonly path: string; readonly documents: readonly unknown[] }[];
}) {
  if (!input?.inventory || !Array.isArray(input.templates))
    throw new Error('invalid normalized input');
  const documents = new Map<string, unknown>();
  for (const template of input.templates) {
    if (!template || typeof template.path !== 'string' || !Array.isArray(template.documents))
      throw new Error('invalid normalized input');
    (template.documents as readonly unknown[]).forEach((document: unknown, index: number) => {
      const documentKey = key(template.path, index);
      if (documents.has(documentKey)) throw new Error('invalid normalized input');
      documents.set(documentKey, document);
    });
  }

  const findings: HelmStatefulClaimFinding[] = [];
  const diagnostics: HelmStatefulClaimDiagnostic[] = [];
  if (input.inventory.completeness !== 'complete') {
    return {
      findings,
      diagnostics: [
        {
          code:
            input.inventory.completeness === 'failed'
              ? ('render-failed' as const)
              : ('render-incomplete' as const),
          evidenceLevel: 'static_tool' as const,
        },
      ],
    };
  }

  const resources = new Map(
    input.inventory.resources.map((item) => [key(item.path, item.documentIndex), item]),
  );
  for (const [documentKey, item] of resources) {
    if (item.apiVersion !== 'apps/v1' || item.kind !== 'StatefulSet') continue;
    const doc = documents.get(documentKey);
    const identity = asResource(item);
    if (!record(doc)) {
      diagnostics.push({
        code: 'inventory-document-mismatch',
        evidenceLevel: 'static_tool',
        templatePath: item.path,
        documentIndex: item.documentIndex,
        resource: identity,
      });
      continue;
    }
    const metadata = own(doc, 'metadata');
    const spec = own(doc, 'spec');
    const podTemplate = record(spec) ? own(spec, 'template') : undefined;
    const podSpec = record(podTemplate) ? own(podTemplate, 'spec') : undefined;
    if (
      own(doc, 'apiVersion') !== item.apiVersion ||
      own(doc, 'kind') !== item.kind ||
      !record(metadata) ||
      own(metadata, 'name') !== item.name ||
      own(metadata, 'namespace') !== item.namespace ||
      !record(spec)
    ) {
      diagnostics.push({
        code: 'inventory-document-mismatch',
        evidenceLevel: 'static_tool',
        templatePath: item.path,
        documentIndex: item.documentIndex,
        resource: identity,
      });
      continue;
    }

    const rawClaims = own(spec, 'volumeClaimTemplates');
    if (rawClaims !== undefined && !Array.isArray(rawClaims)) {
      diagnostics.push({
        code: 'incomplete-pod-inventory',
        evidenceLevel: 'static_tool',
        templatePath: item.path,
        documentIndex: item.documentIndex,
        resource: identity,
      });
      continue;
    }
    const claims: string[] = [];
    let claimsMalformed = false;
    for (const claim of (rawClaims ?? []) as unknown[]) {
      const claimMetadata = record(claim) ? own(claim, 'metadata') : undefined;
      const name = record(claimMetadata) ? own(claimMetadata, 'name') : undefined;
      if (!id(name)) claimsMalformed = true;
      else claims.push(name);
    }
    if (!record(podSpec)) {
      diagnostics.push({
        code: 'incomplete-pod-inventory',
        evidenceLevel: 'static_tool',
        templatePath: item.path,
        documentIndex: item.documentIndex,
        resource: identity,
      });
      continue;
    }
    if (claimsMalformed) {
      diagnostics.push({
        code: 'incomplete-pod-inventory',
        evidenceLevel: 'static_tool',
        templatePath: item.path,
        documentIndex: item.documentIndex,
        resource: identity,
      });
    }

    const consumers = new Set<string>();
    const explicitVolumes = new Set<string>();
    let inventoryComplete = !claimsMalformed;
    const volumes = own(podSpec, 'volumes');
    if (volumes !== undefined) {
      if (!Array.isArray(volumes)) inventoryComplete = false;
      else
        for (const volume of volumes) {
          const name = record(volume) ? own(volume, 'name') : undefined;
          if (!id(name)) inventoryComplete = false;
          else explicitVolumes.add(name);
        }
    }
    for (const group of ['containers', 'initContainers'] as const) {
      const rawContainers = own(podSpec, group);
      if (rawContainers === undefined && group === 'initContainers') continue;
      if (!Array.isArray(rawContainers)) {
        inventoryComplete = false;
        continue;
      }
      for (const container of rawContainers) {
        if (!record(container)) {
          inventoryComplete = false;
          continue;
        }
        for (const field of ['volumeMounts', 'volumeDevices'] as const) {
          const entries = own(container, field);
          if (entries === undefined) continue;
          if (!Array.isArray(entries)) {
            inventoryComplete = false;
            continue;
          }
          for (const entry of entries) {
            const name = record(entry) ? own(entry, 'name') : undefined;
            if (!id(name)) inventoryComplete = false;
            else consumers.add(name);
          }
        }
      }
    }

    if (!inventoryComplete && !claimsMalformed) {
      diagnostics.push({
        code: 'incomplete-pod-inventory',
        evidenceLevel: 'static_tool',
        templatePath: item.path,
        documentIndex: item.documentIndex,
        resource: identity,
      });
    }

    const claimCounts = new Map<string, number>();
    for (const name of claims) claimCounts.set(name, (claimCounts.get(name) ?? 0) + 1);
    for (const [name, count] of claimCounts) {
      if (count > 1) {
        findings.push({
          code: 'ambiguous-claim-template',
          evidenceLevel: 'static_tool',
          templatePath: item.path,
          documentIndex: item.documentIndex,
          resource: identity,
          claimName: name,
        });
        continue;
      }
      if (explicitVolumes.has(name)) {
        diagnostics.push({
          code: 'claim-name-collides-with-volume',
          evidenceLevel: 'static_tool',
          templatePath: item.path,
          documentIndex: item.documentIndex,
          resource: identity,
          claimName: name,
        });
        continue;
      }
      if (inventoryComplete && !consumers.has(name)) {
        findings.push({
          code: 'unused-claim-template',
          evidenceLevel: 'static_tool',
          templatePath: item.path,
          documentIndex: item.documentIndex,
          resource: identity,
          claimName: name,
        });
      }
    }
    if (inventoryComplete) {
      const knownClaims = new Set(claims);
      for (const name of consumers) {
        if (!knownClaims.has(name) && !explicitVolumes.has(name)) {
          findings.push({
            code: 'missing-claim-template',
            evidenceLevel: 'static_tool',
            templatePath: item.path,
            documentIndex: item.documentIndex,
            resource: identity,
            claimName: name,
          });
        }
      }
    }
  }

  findings.sort(
    (a, b) =>
      a.templatePath.localeCompare(b.templatePath) ||
      a.documentIndex - b.documentIndex ||
      a.claimName.localeCompare(b.claimName) ||
      a.code.localeCompare(b.code),
  );
  diagnostics.sort(
    (a, b) =>
      (a.templatePath ?? '').localeCompare(b.templatePath ?? '') ||
      (a.documentIndex ?? -1) - (b.documentIndex ?? -1) ||
      a.code.localeCompare(b.code),
  );
  return { findings, diagnostics };
}
