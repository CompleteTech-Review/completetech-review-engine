import { projectHelmRenderInventory } from './helm-render-inventory.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type Resource = ReturnType<typeof projectHelmRenderInventory>['resources'][number];
type Location = { readonly templatePath: string; readonly documentIndex: number };

export interface HelmJobSuspendDocument extends Location {
  /** The caller-decoded value of spec.suspend; absence means the Kubernetes default false. */
  readonly suspend?: unknown;
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const locationKey = (path: string, index: number) => JSON.stringify([path, index]);
const jobIdentity = (resource: Resource) =>
  JSON.stringify([resource.namespace ?? null, resource.name]);

function readDocuments(documents: readonly HelmJobSuspendDocument[]) {
  if (!Array.isArray(documents) || documents.length > LIMIT)
    throw new Error('invalid normalized input');
  const result = new Map<string, unknown>();
  for (const document of documents) {
    if (
      !document ||
      !pathValid(document.templatePath) ||
      !Number.isSafeInteger(document.documentIndex) ||
      document.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const key = locationKey(document.templatePath, document.documentIndex);
    if (result.has(key)) throw new Error('invalid normalized input');
    result.set(key, document.suspend);
  }
  return result;
}

function jobIndex(inventory: ReturnType<typeof projectHelmRenderInventory>) {
  const jobs = inventory.resources.filter(
    (resource) => resource.apiVersion === 'batch/v1' && resource.kind === 'Job',
  );
  const byIdentity = new Map<string, Resource>();
  for (const resource of jobs) {
    const identity = jobIdentity(resource);
    if (byIdentity.has(identity)) return undefined;
    byIdentity.set(identity, resource);
  }
  return byIdentity;
}

/** Reports retained batch/v1 Jobs whose decoded suspend flag changed from false to true. */
export function compareHelmJobSuspendChanges(input: {
  readonly before: InventoryInput;
  readonly after: InventoryInput;
  readonly beforeDocuments: readonly HelmJobSuspendDocument[];
  readonly afterDocuments: readonly HelmJobSuspendDocument[];
  readonly renderContext: { readonly before: string; readonly after: string };
}) {
  if (
    !input ||
    !input.renderContext ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after)
  )
    throw new Error('invalid normalized input');
  const beforeDocuments = readDocuments(input.beforeDocuments);
  const afterDocuments = readDocuments(input.afterDocuments);
  const before = projectHelmRenderInventory(input.before);
  const after = projectHelmRenderInventory(input.after);
  const empty = (
    code: 'incomparable-render-context' | 'render-unavailable' | 'duplicate-job-identity',
  ) => ({
    changes: [],
    unassessed: [],
    diagnostics: [{ code, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });
  if (input.renderContext.before !== input.renderContext.after)
    return empty('incomparable-render-context');
  if (before.completeness !== 'complete' || after.completeness !== 'complete')
    return empty('render-unavailable');
  const priorJobs = jobIndex(before);
  const currentJobs = jobIndex(after);
  if (!priorJobs || !currentJobs) return empty('duplicate-job-identity');

  const changes: {
    readonly code: 'job-suspended';
    readonly apiVersion: 'batch/v1';
    readonly kind: 'Job';
    readonly name: string;
    readonly namespace?: string;
    readonly before: Location;
    readonly after: Location;
    readonly evidenceLevel: 'static_tool';
  }[] = [];
  const unassessed: {
    readonly code:
      'missing-suspend-data' | 'invalid-suspend-value' | 'prior-suspend-data-unavailable';
    readonly apiVersion: 'batch/v1';
    readonly kind: 'Job';
    readonly name: string;
    readonly namespace?: string;
    readonly location: Location;
    readonly evidenceLevel: 'static_tool';
  }[] = [];

  for (const [identity, current] of currentJobs) {
    const prior = priorJobs.get(identity);
    if (!prior) continue; // New Jobs have no retained state to compare.
    const currentLocation = current.source;
    const priorLocation = prior.source;
    const key = locationKey(currentLocation.templatePath, currentLocation.documentIndex);
    const currentHasDocument = afterDocuments.has(key);
    const currentValue = afterDocuments.get(key);
    if (!currentHasDocument) {
      unassessed.push({
        code: 'missing-suspend-data',
        ...jobFields(current),
        location: currentLocation,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if (currentValue !== undefined && typeof currentValue !== 'boolean') {
      unassessed.push({
        code: 'invalid-suspend-value',
        ...jobFields(current),
        location: currentLocation,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const priorKey = locationKey(priorLocation.templatePath, priorLocation.documentIndex);
    if (!beforeDocuments.has(priorKey)) {
      if (currentValue === true)
        unassessed.push({
          code: 'prior-suspend-data-unavailable',
          ...jobFields(current),
          location: priorLocation,
          evidenceLevel: 'static_tool',
        });
      continue;
    }
    const priorValue = beforeDocuments.get(priorKey);
    if (priorValue !== undefined && typeof priorValue !== 'boolean') {
      unassessed.push({
        code: 'invalid-suspend-value',
        ...jobFields(prior),
        location: priorLocation,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    if ((priorValue ?? false) === false && currentValue === true) {
      changes.push({
        code: 'job-suspended',
        ...jobFields(current),
        before: priorLocation,
        after: currentLocation,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return { changes, unassessed, diagnostics: [], evidenceCeiling: 'static_tool' as const };
}

function jobFields(resource: Resource) {
  return {
    apiVersion: 'batch/v1' as const,
    kind: 'Job' as const,
    name: resource.name,
    ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
  };
}
