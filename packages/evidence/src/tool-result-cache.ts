/** All fields are supplied by trusted server code after admission and validation. */
export interface ToolResultKey {
  readonly tenantId: string;
  readonly toolId: string;
  readonly version: string;
  readonly configDigest: string;
  readonly blobDigest: string;
}
export interface ToolResultMetrics {
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
}
export interface TenantToolResultRemoval {
  readonly entriesRemoved: number;
  readonly bytesRemoved: number;
}
export interface ToolResultStore {
  get(key: ToolResultKey): Uint8Array | undefined;
  put(key: ToolResultKey, output: Uint8Array): boolean;
  removeTenant(tenantId: string): TenantToolResultRemoval;
}
export type ToolExecutionResult =
  { readonly status: 'succeeded'; readonly output: Uint8Array } | { readonly status: 'failed' };

function snapshotKey(key: ToolResultKey): ToolResultKey {
  const { tenantId, toolId, version, configDigest, blobDigest } = key;
  if (
    typeof tenantId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(tenantId) ||
    typeof toolId !== 'string' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(toolId) ||
    toolId.length > 64 ||
    typeof version !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,127}$/u.test(version) ||
    typeof configDigest !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(configDigest) ||
    typeof blobDigest !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(blobDigest)
  )
    throw new TypeError('Invalid tool result key');
  return { tenantId, toolId, version, configDigest, blobDigest };
}
function encode(key: ToolResultKey): string {
  return JSON.stringify([key.tenantId, key.toolId, key.version, key.configDigest, key.blobDigest]);
}

/** Synchronous operations are atomic within one JavaScript isolate. */
export class MemoryToolResultStore implements ToolResultStore {
  private readonly entries = new Map<
    string,
    { output: Uint8Array; toolId: string; tenantId: string }
  >();
  private readonly counts = new Map<string, { hits: number; misses: number; evictions: number }>();
  private readonly removedTenants = new Set<string>();
  private used = 0;
  constructor(private readonly budget: number) {
    if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError('Invalid byte budget');
  }
  get bytesUsed(): number {
    return this.used;
  }
  get byteBudget(): number {
    return this.budget;
  }
  private counter(toolId: string) {
    let value = this.counts.get(toolId);
    if (!value) {
      value = { hits: 0, misses: 0, evictions: 0 };
      this.counts.set(toolId, value);
    }
    return value;
  }
  metrics(toolId: string): ToolResultMetrics {
    return { ...(this.counts.get(toolId) ?? { hits: 0, misses: 0, evictions: 0 }) };
  }
  get(input: ToolResultKey): Uint8Array | undefined {
    const key = snapshotKey(input);
    const id = encode(key);
    if (this.removedTenants.has(key.tenantId)) {
      this.counter(key.toolId).misses++;
      return undefined;
    }
    const entry = this.entries.get(id);
    if (!entry) {
      this.counter(key.toolId).misses++;
      return undefined;
    }
    this.counter(key.toolId).hits++;
    this.entries.delete(id);
    this.entries.set(id, entry);
    return Uint8Array.from(entry.output);
  }
  put(input: ToolResultKey, output: Uint8Array): boolean {
    const key = snapshotKey(input);
    if (this.removedTenants.has(key.tenantId)) return false;
    if (
      !(output instanceof Uint8Array) ||
      output.byteLength === 0 ||
      output.byteLength > this.budget
    )
      return false;
    // Snapshot the byte view itself; Uint8Array.from would consume an overridden iterator.
    const copy = new Uint8Array(output.buffer, output.byteOffset, output.byteLength).slice();
    if (copy.byteLength === 0 || copy.byteLength > this.budget) return false;
    const id = encode(key);
    const previous = this.entries.get(id);
    if (previous) {
      this.entries.delete(id);
      this.used -= previous.output.byteLength;
    }
    while (this.used + copy.byteLength > this.budget) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) throw new Error('Cache accounting error');
      const [oldId, entry] = oldest;
      this.entries.delete(oldId);
      this.used -= entry.output.byteLength;
      this.counter(entry.toolId).evictions++;
    }
    this.entries.set(id, { output: copy, toolId: key.toolId, tenantId: key.tenantId });
    this.used += copy.byteLength;
    return true;
  }
  /** Permanently disables this tenant in this store instance and erases its retained bytes. */
  removeTenant(tenantId: string): TenantToolResultRemoval {
    if (typeof tenantId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(tenantId))
      throw new TypeError('Invalid tenant ID');
    this.removedTenants.add(tenantId);
    let entriesRemoved = 0;
    let bytesRemoved = 0;
    for (const [id, entry] of this.entries) {
      if (entry.tenantId !== tenantId) continue;
      this.entries.delete(id);
      entriesRemoved++;
      bytesRemoved += entry.output.byteLength;
    }
    this.used -= bytesRemoved;
    return { entriesRemoved, bytesRemoved };
  }
}

/** Concurrent misses execute independently; only successful nonempty bounded output is retained. */
export async function getOrExecuteToolResult(
  store: ToolResultStore,
  input: ToolResultKey,
  execute: () => Promise<ToolExecutionResult>,
): Promise<ToolExecutionResult> {
  const key = snapshotKey(input);
  const cached = store.get(key);
  if (cached !== undefined) return { status: 'succeeded', output: cached };
  const result = await execute();
  if (result.status === 'succeeded') store.put(key, result.output);
  return result;
}
