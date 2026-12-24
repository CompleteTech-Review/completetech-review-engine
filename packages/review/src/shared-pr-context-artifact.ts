import { createHash } from 'node:crypto';
import { buildSharedPrContext, SharedPrContextError } from './shared-pr-context.js';

const DOMAIN = 'ctr-shared-pr-context-v1\n';
const MAX_CONTEXT_BYTES = 8_388_608;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type SharedPrContextArtifact = ReturnType<typeof buildSharedPrContext>;

export type SharedPrContextRunBinding = Readonly<{
  tenantId: string;
  runId: string;
  snapshotId: string;
  repositoryId: string;
  pullNumber: number;
  headSha: string;
  app: 'review' | 'planner';
  installationId: string;
  githubAppId: number;
  githubInstallationId: number;
  githubRepositoryId: number;
  owner: string;
  repo: string;
}>;

type RunKey = Readonly<Pick<SharedPrContextRunBinding, 'tenantId' | 'runId'>>;
type Sources = Readonly<{ capture: unknown; auxiliary: unknown }>;

export interface SharedPrContextArtifactRepository {
  /**
   * Serialize creation per tenant and run. Invoke create only for an absent key,
   * with at most one creator in flight. Commit the result before returning and
   * keep it immutable on subsequent calls, including retries after a lost
   * acknowledgement. A rejected create leaves the key absent and eligible for
   * retry.
   */
  getOrCreate(
    key: RunKey,
    create: () => Promise<SharedPrContextArtifact>,
    signal?: AbortSignal,
  ): Promise<SharedPrContextArtifact>;
}

export class SharedPrContextArtifactError extends Error {
  constructor(readonly reason: 'invalid_request' | 'invalid_artifact' | 'binding_mismatch') {
    super(`Shared PR context artifact ${reason}`);
    this.name = 'SharedPrContextArtifactError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readArtifact(
  value: unknown,
  binding: SharedPrContextRunBinding,
  budgetBytes: number,
): SharedPrContextArtifact {
  if (!isRecord(value)) throw new SharedPrContextArtifactError('invalid_artifact');
  const { formatVersion, encodedContext, contextHash, byteLength } = value;
  if (
    formatVersion !== 1 ||
    typeof encodedContext !== 'string' ||
    encodedContext.length > MAX_CONTEXT_BYTES ||
    !encodedContext.startsWith(DOMAIN) ||
    /[\uD800-\uDFFF]/u.test(encodedContext)
  ) {
    throw new SharedPrContextArtifactError('invalid_artifact');
  }

  const length = Buffer.byteLength(encodedContext, 'utf8');
  if (
    length > MAX_CONTEXT_BYTES ||
    byteLength !== length ||
    createHash('sha256').update(encodedContext, 'utf8').digest('hex') !== contextHash
  ) {
    throw new SharedPrContextArtifactError('invalid_artifact');
  }

  let payload: unknown;
  try {
    payload = JSON.parse(encodedContext.slice(DOMAIN.length));
  } catch {
    throw new SharedPrContextArtifactError('invalid_artifact');
  }
  if (!isRecord(payload) || payload.formatVersion !== 1 || !isRecord(payload.binding)) {
    throw new SharedPrContextArtifactError('invalid_artifact');
  }

  const storedBinding = payload.binding;
  const fields = Object.entries(binding);
  if (
    Object.keys(storedBinding).length !== fields.length ||
    fields.some(
      ([key, expected]) => !Object.hasOwn(storedBinding, key) || storedBinding[key] !== expected,
    )
  ) {
    throw new SharedPrContextArtifactError('binding_mismatch');
  }
  if (length > budgetBytes) throw new SharedPrContextError('budget_exceeded');
  return Object.freeze({ formatVersion, encodedContext, contextHash, byteLength });
}

/** The caller establishes run authority and supplies already authorized sources. */
export async function resolveSharedPrContextArtifact(
  repository: SharedPrContextArtifactRepository,
  request: Readonly<{ binding: SharedPrContextRunBinding; budgetBytes: number }>,
  loadSources: () => Sources | Promise<Sources>,
  signal?: AbortSignal,
): Promise<SharedPrContextArtifact> {
  signal?.throwIfAborted();
  const binding = Object.freeze({ ...request.binding });
  const { budgetBytes } = request;
  const key = Object.freeze({ tenantId: binding.tenantId, runId: binding.runId });
  if (
    typeof key.tenantId !== 'string' ||
    !UUID.test(key.tenantId) ||
    typeof key.runId !== 'string' ||
    !UUID.test(key.runId) ||
    !Number.isSafeInteger(budgetBytes) ||
    budgetBytes < 1 ||
    budgetBytes > MAX_CONTEXT_BYTES
  ) {
    throw new SharedPrContextArtifactError('invalid_request');
  }

  const stored = await repository.getOrCreate(
    key,
    async () => {
      signal?.throwIfAborted();
      const { capture, auxiliary } = await loadSources();
      signal?.throwIfAborted();
      return buildSharedPrContext({ binding, capture, auxiliary, budgetBytes });
    },
    signal,
  );
  signal?.throwIfAborted();
  return readArtifact(stored, binding, budgetBytes);
}
