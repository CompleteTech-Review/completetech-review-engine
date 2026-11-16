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
  if (
    !value ||
    !validId(value.modelId) ||
    !Number.isSafeInteger(value.modelVersion) ||
    value.modelVersion < 1
  )
    throw new Error();
  return { modelId: value.modelId, modelVersion: value.modelVersion };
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
  if (
    !Number.isSafeInteger(options.timeoutMs) ||
    options.timeoutMs < 1 ||
    options.timeoutMs > MAX_WAIT_MS ||
    !Number.isSafeInteger(options.maxConcurrency) ||
    options.maxConcurrency < 1 ||
    options.maxConcurrency > 128
  )
    throw new CatalogUnavailableError();
  const { timeoutMs, maxConcurrency } = options;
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
          if (
            !result ||
            !result.principal ||
            result.principal.verified !== true ||
            !validId(result.tenantId) ||
            !validId(result.actorId) ||
            result.principal.tenantId !== result.tenantId ||
            result.principal.actorId !== result.actorId ||
            !Number.isSafeInteger(result.expiresAt) ||
            !Array.isArray(result.permitted) ||
            !Array.isArray(result.metadata) ||
            result.permitted.length > MAX_ITEMS ||
            result.metadata.length > MAX_ITEMS
          )
            throw new Error();
          ensureCurrent(result.expiresAt);
          const refs = Array.from(result.permitted, reference);
          const allowed = new Set(refs.map(key));
          if (allowed.size !== refs.length || result.metadata.length !== refs.length)
            throw new Error();
          const seen = new Set<string>();
          const items = Array.from(result.metadata, (item): CatalogItem => {
            const ref = reference(item);
            const id = key(ref);
            if (
              item.tenantId !== result.tenantId ||
              !allowed.has(id) ||
              seen.has(id) ||
              !Array.isArray(item.capabilities) ||
              item.capabilities.length > 2 ||
              Array.from(item.capabilities).some(
                (cap) => cap !== 'streaming' && cap !== 'structuredOutput',
              ) ||
              new Set(item.capabilities).size !== item.capabilities.length
            )
              throw new Error();
            seen.add(id);
            return { ...ref, capabilities: [...item.capabilities] };
          });
          if (seen.size !== allowed.size) throw new Error();
          const audit = await ports.audit(
            {
              tenantId: result.tenantId,
              actorId: result.actorId,
              references: refs.map((ref) => ({ ...ref })),
            },
            controller.signal,
          );
          if (!audit || audit.committed !== true) throw new Error();
          ensureCurrent(result.expiresAt);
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
