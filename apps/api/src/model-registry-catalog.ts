/** Server-only seam. Its ports are trusted composition, never request input. */
export interface CatalogReference {
  modelId: string;
  modelVersion: number;
}
export interface CatalogItem extends CatalogReference {
  capabilities: ('streaming' | 'structuredOutput')[];
}
export interface CatalogPorts {
  resolve(signal: AbortSignal): Promise<{
    principal: { verified: true; tenantId: string; actorId: string };
    tenantId: string;
    actorId: string;
    expiresAt: number;
    permitted: CatalogReference[];
    metadata: (CatalogItem & { tenantId: string })[];
  }>;
  audit(
    input: { tenantId: string; actorId: string; references: CatalogReference[] },
    signal: AbortSignal,
  ): Promise<{ committed: true }>;
}

const MAX_ITEMS = 128;
const MAX_WAIT_MS = 30_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const key = (ref: CatalogReference) => `${ref.modelId}:${ref.modelVersion}`;
function reference(value: CatalogReference): CatalogReference {
  if (!value) throw new Error();
  const modelId = value.modelId;
  const modelVersion = value.modelVersion;
  if (!validId(modelId) || !Number.isSafeInteger(modelVersion) || modelVersion < 1)
    throw new Error();
  return { modelId, modelVersion };
}

function snapshot<T>(value: T[], maximum: number): T[] {
  if (!Array.isArray(value)) throw new Error();
  const length = value.length;
  if (!Number.isSafeInteger(length) || length < 0 || length > maximum) throw new Error();
  const result: T[] = [];
  for (let i = 0; i < length; i++) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) throw new Error();
    result.push(value[i]!);
  }
  return result;
}

/** All failures have the same fixed message and never retain port errors as causes. */
export class CatalogUnavailableError extends Error {
  constructor() {
    super('Catalog unavailable');
    this.name = 'CatalogUnavailableError';
  }
}

export function createModelRegistryCatalog(
  ports: CatalogPorts,
  options: { timeoutMs: number; maxConcurrency: number },
) {
  let timeoutMs: number;
  let maxConcurrency: number;
  try {
    ({ timeoutMs, maxConcurrency } = options);
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > MAX_WAIT_MS ||
      !Number.isSafeInteger(maxConcurrency) ||
      maxConcurrency < 1 ||
      maxConcurrency > 128
    )
      throw new Error();
  } catch {
    throw new CatalogUnavailableError();
  }
  let active = 0;
  return {
    async list(signal?: AbortSignal): Promise<CatalogItem[]> {
      if (active >= maxConcurrency || signal?.aborted) throw new CatalogUnavailableError();
      active++;
      const controller = new AbortController();
      const deadline = Date.now() + timeoutMs;
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(abort, timeoutMs);
      const ensureCurrent = (expiresAt: number) => {
        if (controller.signal.aborted || Date.now() >= deadline || Date.now() >= expiresAt)
          throw new Error();
      };
      const work = (async () => {
        try {
          const result = await ports.resolve(controller.signal);
          if (!result) throw new Error();
          const principal = result.principal;
          const tenantId = result.tenantId;
          const actorId = result.actorId;
          const expiresAt = result.expiresAt;
          const permitted = result.permitted;
          const metadata = result.metadata;
          if (
            !principal ||
            principal.verified !== true ||
            !validId(tenantId) ||
            !validId(actorId) ||
            principal.tenantId !== tenantId ||
            principal.actorId !== actorId ||
            !Number.isSafeInteger(expiresAt)
          )
            throw new Error();
          ensureCurrent(expiresAt);
          const refs = snapshot(permitted, MAX_ITEMS).map(reference);
          const metadataSnapshot = snapshot(metadata, MAX_ITEMS);
          const allowed = new Set(refs.map(key));
          if (allowed.size !== refs.length || metadataSnapshot.length !== refs.length)
            throw new Error();
          const seen = new Set<string>();
          const items = metadataSnapshot.map((item): CatalogItem => {
            const ref = reference(item);
            const id = key(ref);
            const itemTenantId = item.tenantId;
            const capabilities = snapshot(item.capabilities, 2);
            if (
              itemTenantId !== tenantId ||
              !allowed.has(id) ||
              seen.has(id) ||
              capabilities.some((cap) => cap !== 'streaming' && cap !== 'structuredOutput') ||
              new Set(capabilities).size !== capabilities.length
            )
              throw new Error();
            seen.add(id);
            return { ...ref, capabilities };
          });
          if (seen.size !== allowed.size) throw new Error();
          const audit = await ports.audit(
            {
              tenantId,
              actorId,
              references: refs.map((ref) => ({ ...ref })),
            },
            controller.signal,
          );
          if (!audit || audit.committed !== true) throw new Error();
          ensureCurrent(expiresAt);
          return items;
        } catch {
          throw new CatalogUnavailableError();
        }
      })();
      // A timed-out operation retains its slot until all underlying port work settles.
      void work.then(
        () => {
          active--;
        },
        () => {
          active--;
        },
      );
      try {
        return await Promise.race([
          work,
          new Promise<never>((_, reject) => {
            if (controller.signal.aborted) reject(new CatalogUnavailableError());
            else
              controller.signal.addEventListener(
                'abort',
                () => reject(new CatalogUnavailableError()),
                { once: true },
              );
          }),
        ]);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    },
  };
}
