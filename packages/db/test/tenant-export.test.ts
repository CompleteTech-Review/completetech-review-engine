import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  assembleTenantExport,
  type TenantExportInventory,
  type TenantExportReader,
  type TenantExportSink,
} from '../src/tenant-export.js';

const tenant = 'tenant-a';
const bytes = new TextEncoder().encode('snapshot bytes');
const sha = createHash('sha256').update(bytes).digest('hex');
const inventory: TenantExportInventory = {
  tenantId: tenant,
  completeSources: { reviews: true, findings: true, snapshots: true },
  records: [
    { tenantId: tenant, source: 'findings', identity: 'f-2' },
    { tenantId: tenant, source: 'reviews', identity: 'r-1' },
    { tenantId: tenant, source: 'findings', identity: 'f-1' },
  ],
  objects: [{ tenantId: tenant, identity: 'snap-1', sha256: sha }],
};

function fixture(input = inventory, content = bytes) {
  const entries = new Map<string, Uint8Array>();
  const reader: TenantExportReader = {
    async readProjection(ref) {
      return {
        tenantId: ref.tenantId,
        source: ref.source,
        identity: ref.identity,
        fields: { label: ref.identity },
      };
    },
    async readObject() {
      return (async function* () {
        yield content;
      })();
    },
  };
  const sink: TenantExportSink = {
    async write(path, chunks) {
      const parts: Uint8Array[] = [];
      for await (const part of chunks) parts.push(part);
      const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
      let offset = 0;
      for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
      }
      entries.set(path, result);
    },
  };
  return { input, entries, reader, sink };
}

describe('assembleTenantExport', () => {
  it('writes deterministically ordered records, empty sources, object bytes, and a readback manifest', async () => {
    const a = fixture();
    const manifest = await assembleTenantExport(a.input, a.reader, a.sink);
    const b = fixture({ ...inventory, records: [...inventory.records].reverse() });
    await assembleTenantExport(b.input, b.reader, b.sink);
    expect([...a.entries].map(([path, value]) => [path, [...value]])).toEqual(
      [...b.entries].map(([path, value]) => [path, [...value]]),
    );
    expect(new TextDecoder().decode(a.entries.get('records/findings.ndjson'))).toBe(
      '{"identity":"f-1","label":"f-1","source":"findings"}\n{"identity":"f-2","label":"f-2","source":"findings"}\n',
    );
    expect(manifest.sources.snapshots.count).toBe(0);
    expect(a.entries.get(`objects/${createHash('sha256').update('snap-1').digest('hex')}`)).toEqual(
      bytes,
    );
    expect(JSON.parse(new TextDecoder().decode(a.entries.get('manifest.json')!))).toEqual(manifest);
  });

  it('rejects foreign tenants, duplicate identities, incomplete pages, absent records, and secrets', async () => {
    const foreign = fixture({
      ...inventory,
      records: [{ ...inventory.records[0]!, tenantId: 'tenant-b' }],
    });
    await expect(
      assembleTenantExport(foreign.input, foreign.reader, foreign.sink),
    ).rejects.toMatchObject({ reason: 'scope_mismatch' });
    const duplicate = fixture({
      ...inventory,
      records: [inventory.records[0]!, inventory.records[0]!],
    });
    await expect(
      assembleTenantExport(duplicate.input, duplicate.reader, duplicate.sink),
    ).rejects.toMatchObject({ reason: 'duplicate_identity' });
    const incomplete = fixture({
      ...inventory,
      completeSources: { ...inventory.completeSources, findings: false },
    });
    await expect(
      assembleTenantExport(incomplete.input, incomplete.reader, incomplete.sink),
    ).rejects.toMatchObject({ reason: 'incomplete_inventory' });
    const absent = fixture();
    absent.reader.readProjection = async () => null;
    await expect(
      assembleTenantExport(absent.input, absent.reader, absent.sink),
    ).rejects.toMatchObject({ reason: 'missing_source' });
    const secret = fixture();
    secret.reader.readProjection = async (ref) => ({
      tenantId: ref.tenantId,
      source: ref.source,
      identity: ref.identity,
      fields: { accessToken: 'never-export' },
    });
    await expect(
      assembleTenantExport(secret.input, secret.reader, secret.sink),
    ).rejects.toMatchObject({ reason: 'invalid_projection' });
  });

  it('rejects mismatched objects and does not publish a completion manifest after interruption', async () => {
    const mismatch = fixture(inventory, new TextEncoder().encode('wrong bytes'));
    await expect(
      assembleTenantExport(mismatch.input, mismatch.reader, mismatch.sink),
    ).rejects.toMatchObject({ reason: 'digest_mismatch' });
    expect(mismatch.entries.has('manifest.json')).toBe(false);
    const interrupted = fixture();
    let writes = 0;
    interrupted.sink.write = async (path, chunks) => {
      if (++writes === 2) throw new Error('sink interruption');
      const parts: Uint8Array[] = [];
      for await (const part of chunks) parts.push(part);
      interrupted.entries.set(path, parts[0] ?? new Uint8Array());
    };
    await expect(
      assembleTenantExport(interrupted.input, interrupted.reader, interrupted.sink),
    ).rejects.toThrow('sink interruption');
    expect(interrupted.entries.has('manifest.json')).toBe(false);
  });

  it('keeps two tenant exports isolated', async () => {
    const first = fixture();
    const secondInventory = {
      ...inventory,
      tenantId: 'tenant-b',
      records: inventory.records.map((ref) => ({ ...ref, tenantId: 'tenant-b' })),
      objects: inventory.objects.map((ref) => ({ ...ref, tenantId: 'tenant-b' })),
    };
    const second = fixture(secondInventory);
    await assembleTenantExport(first.input, first.reader, first.sink);
    const result = await assembleTenantExport(second.input, second.reader, second.sink);
    expect(result.tenantId).toBe('tenant-b');
    expect(
      JSON.parse(new TextDecoder().decode(second.entries.get('manifest.json')!)).tenantId,
    ).toBe('tenant-b');
  });
});
