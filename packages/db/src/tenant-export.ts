import { createHash } from 'node:crypto';

export const TENANT_EXPORT_FORMAT = 'ctr-tenant-export/v1';
export type TenantExportSource = 'reviews' | 'findings' | 'snapshots';

export interface TenantExportRecordRef {
  readonly tenantId: string;
  readonly source: TenantExportSource;
  readonly identity: string;
}
export interface TenantExportObjectRef {
  readonly tenantId: string;
  readonly identity: string;
  readonly sha256: string;
}
export interface TenantExportInventory {
  readonly tenantId: string;
  /** The inventory producer must assert each source was fully paginated. */
  readonly completeSources: Readonly<Record<TenantExportSource, boolean>>;
  readonly records: readonly TenantExportRecordRef[];
  readonly objects: readonly TenantExportObjectRef[];
}
export interface TenantExportProjection {
  readonly tenantId: string;
  readonly source: TenantExportSource;
  readonly identity: string;
  readonly fields: Readonly<Record<string, unknown>>;
}
export interface TenantExportReader {
  readProjection(ref: TenantExportRecordRef): Promise<TenantExportProjection | null>;
  readObject(ref: TenantExportObjectRef): Promise<AsyncIterable<Uint8Array>>;
}
export interface TenantExportSink {
  /** Streams one private archive entry; callers discard this sink on any error. */
  write(path: string, chunks: AsyncIterable<Uint8Array>): Promise<void>;
}
export interface TenantExportManifest {
  readonly format: typeof TENANT_EXPORT_FORMAT;
  readonly tenantId: string;
  readonly sources: Readonly<
    Record<TenantExportSource, { readonly count: number; readonly sha256: string }>
  >;
  readonly objects: {
    readonly count: number;
    readonly sha256: string;
    readonly entries: readonly { readonly identity: string; readonly sha256: string }[];
  };
}

export class TenantExportError extends Error {
  constructor(
    readonly reason:
      | 'invalid_inventory'
      | 'incomplete_inventory'
      | 'scope_mismatch'
      | 'duplicate_identity'
      | 'missing_source'
      | 'digest_mismatch'
      | 'invalid_projection',
  ) {
    super(`Tenant export ${reason}`);
    this.name = 'TenantExportError';
  }
}

const sources: readonly TenantExportSource[] = ['reviews', 'findings', 'snapshots'];
const deniedKey = /(?:credential|secret|password|token|api[_-]?key|private[_-]?key|authorization)/i;
const digest = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const fail = (reason: ConstructorParameters<typeof TenantExportError>[0]): never => {
  throw new TenantExportError(reason);
};

function stable(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    return fail('invalid_projection');
  const entries = Object.entries(value).sort(([a], [b]) => compare(a, b));
  if (entries.some(([key]) => deniedKey.test(key))) return fail('invalid_projection');
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
}

function validateInventory(inventory: TenantExportInventory): void {
  if (!inventory.tenantId || !Array.isArray(inventory.records) || !Array.isArray(inventory.objects))
    fail('invalid_inventory');
  if (sources.some((source) => inventory.completeSources[source] !== true))
    fail('incomplete_inventory');
  const seen = new Set<string>();
  for (const ref of inventory.records) {
    if (ref.tenantId !== inventory.tenantId) fail('scope_mismatch');
    if (!sources.includes(ref.source) || !ref.identity) fail('invalid_inventory');
    const key = `${ref.source}\0${ref.identity}`;
    if (seen.has(key)) fail('duplicate_identity');
    seen.add(key);
  }
  const objects = new Set<string>();
  for (const ref of inventory.objects) {
    if (ref.tenantId !== inventory.tenantId) fail('scope_mismatch');
    if (!ref.identity || !/^[a-f0-9]{64}$/.test(ref.sha256)) fail('invalid_inventory');
    if (objects.has(ref.identity)) fail('duplicate_identity');
    objects.add(ref.identity);
  }
}

async function* one(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
}
async function* lines(values: readonly string[]): AsyncIterable<Uint8Array> {
  const encoder = new TextEncoder();
  for (const value of values) yield encoder.encode(value);
}

/** Assemble a deterministic private archive from a trusted, already-complete inventory. */
export async function assembleTenantExport(
  inventory: TenantExportInventory,
  reader: TenantExportReader,
  sink: TenantExportSink,
): Promise<TenantExportManifest> {
  validateInventory(inventory);
  const perSource = Object.fromEntries(sources.map((source) => [source, [] as string[]])) as Record<
    TenantExportSource,
    string[]
  >;
  const records = [...inventory.records].sort(
    (a, b) => compare(a.source, b.source) || compare(a.identity, b.identity),
  );
  for (const ref of records) {
    const row = await reader.readProjection(ref);
    if (row === null) throw new TenantExportError('missing_source');
    if (
      row.tenantId !== inventory.tenantId ||
      row.source !== ref.source ||
      row.identity !== ref.identity
    )
      fail('scope_mismatch');
    const line = `${stable({ ...row.fields, identity: ref.identity, source: ref.source })}\n`;
    perSource[ref.source].push(line);
  }
  const sourceManifest = {} as Record<TenantExportSource, { count: number; sha256: string }>;
  for (const source of sources) {
    const content = perSource[source].join('');
    await sink.write(`records/${source}.ndjson`, lines(perSource[source]));
    sourceManifest[source] = { count: perSource[source].length, sha256: digest(content) };
  }
  const objects = [...inventory.objects].sort((a, b) => compare(a.identity, b.identity));
  const objectHash = createHash('sha256');
  for (const ref of objects) {
    const contentHash = createHash('sha256');
    async function* verifiedBytes(): AsyncIterable<Uint8Array> {
      for await (const chunk of await reader.readObject(ref)) {
        const copy = new Uint8Array(chunk);
        contentHash.update(copy);
        objectHash.update(ref.identity).update('\0').update(copy);
        yield copy;
      }
      if (contentHash.digest('hex') !== ref.sha256) fail('digest_mismatch');
    }
    await sink.write(`objects/${digest(ref.identity)}`, verifiedBytes());
  }
  const manifest: TenantExportManifest = {
    format: TENANT_EXPORT_FORMAT,
    tenantId: inventory.tenantId,
    sources: sourceManifest,
    objects: {
      count: objects.length,
      sha256: objectHash.digest('hex'),
      entries: objects.map(({ identity, sha256 }) => ({ identity, sha256 })),
    },
  };
  await sink.write('manifest.json', one(new TextEncoder().encode(`${stable(manifest)}\n`)));
  return manifest;
}
