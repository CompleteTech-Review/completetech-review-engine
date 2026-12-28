/** Offline projection of caller-normalized kubeconform results; no provenance is established. */
export const MANIFEST_VALIDATION_VERSION = '1.0.0';

type Status = 'valid' | 'invalid' | 'skipped' | 'unsupported-schema';
export interface ManifestResource {
  readonly documentIndex: number;
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}
export interface ManifestReportEntry extends ManifestResource {
  readonly path: string;
  readonly status: Status;
  readonly schemaVersion?: string;
}
export interface ManifestInventoryFile {
  readonly path: string;
  readonly resources: readonly ManifestResource[];
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

function checkResource(value: ManifestResource): void {
  if (
    !value ||
    typeof value !== 'object' ||
    !Number.isSafeInteger(value.documentIndex) ||
    value.documentIndex < 0 ||
    !identifier(value.apiVersion) ||
    !identifier(value.kind) ||
    !identifier(value.name) ||
    (value.namespace !== undefined && !identifier(value.namespace))
  )
    throw new Error('invalid normalized input');
}
function cleanResource({
  documentIndex,
  apiVersion,
  kind,
  name,
  namespace,
}: ManifestResource): ManifestResource {
  return {
    documentIndex,
    apiVersion,
    kind,
    name,
    ...(namespace === undefined ? {} : { namespace }),
  };
}
const key = (path: string, resource: ManifestResource) =>
  JSON.stringify([
    path,
    resource.documentIndex,
    resource.apiVersion,
    resource.kind,
    resource.name,
    resource.namespace ?? null,
  ]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The caller must authenticate and bind the inventory and report to the same reviewed snapshot. */
export function projectManifestValidation(input: {
  readonly inventory: readonly ManifestInventoryFile[];
  readonly report: readonly ManifestReportEntry[];
}) {
  if (
    !input ||
    !Array.isArray(input.inventory) ||
    !Array.isArray(input.report) ||
    input.inventory.length > LIMIT ||
    input.report.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const inventory = new Map<string, { path: string; resource: ManifestResource }>();
  const paths = new Set<string>();
  for (const file of input.inventory) {
    if (
      !file ||
      !pathValid(file.path) ||
      paths.has(file.path) ||
      !Array.isArray(file.resources) ||
      file.resources.length > LIMIT
    )
      throw new Error('invalid normalized input');
    paths.add(file.path);
    const indexes = new Set<number>();
    for (const resource of file.resources) {
      checkResource(resource);
      if (indexes.has(resource.documentIndex) || inventory.size >= LIMIT)
        throw new Error('invalid normalized input');
      indexes.add(resource.documentIndex);
      inventory.set(key(file.path, resource), {
        path: file.path,
        resource: cleanResource(resource),
      });
    }
  }
  const matches = new Map<string, Map<string, { status: Status; schemaVersion?: string }>>();
  const unmatched = new Map<string, { path: string; resource: ManifestResource }>();
  for (const entry of input.report) {
    checkResource(entry);
    if (
      !pathValid(entry.path) ||
      !['valid', 'invalid', 'skipped', 'unsupported-schema'].includes(entry.status) ||
      (entry.schemaVersion !== undefined && !identifier(entry.schemaVersion))
    )
      throw new Error('invalid normalized input');
    const id = key(entry.path, entry);
    if (!inventory.has(id)) {
      unmatched.set(id, { path: entry.path, resource: cleanResource(entry) });
      continue;
    }
    const values = matches.get(id) ?? new Map();
    const value = {
      status: entry.status,
      ...(entry.schemaVersion === undefined ? {} : { schemaVersion: entry.schemaVersion }),
    };
    values.set(JSON.stringify([entry.status, entry.schemaVersion ?? null]), value);
    matches.set(id, values);
  }
  const diagnostics: {
    code: 'conflicting-results' | 'unmatched-result';
    path: string;
    resource: ManifestResource;
  }[] = [];
  const resources = [...inventory]
    .sort(([a], [b]) => compare(a, b))
    .map(([id, item]) => {
      const values = matches.get(id);
      const value = values?.size === 1 ? values.values().next().value : undefined;
      const status = values && values.size > 1 ? 'conflict' : (value?.status ?? 'unknown');
      if (status === 'conflict') diagnostics.push({ code: 'conflicting-results', ...item });
      return {
        path: item.path,
        ...item.resource,
        status,
        ...(status === 'conflict' && values
          ? {
              alternatives: [...values]
                .sort(([a], [b]) => compare(a, b))
                .map(([, alternative]) => alternative),
            }
          : {}),
        ...(value?.schemaVersion === undefined ? {} : { schemaVersion: value.schemaVersion }),
        evidenceLevel: 'static_tool' as const,
      };
    });
  for (const [, item] of [...unmatched].sort(([a], [b]) => compare(a, b)))
    diagnostics.push({ code: 'unmatched-result', ...item });
  return { validatorVersion: MANIFEST_VALIDATION_VERSION, resources, diagnostics };
}
