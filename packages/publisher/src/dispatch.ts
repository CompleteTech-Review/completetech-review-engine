import type { createCheckPublicationStore, CheckClaim } from '@ctr/db';
import {
  openCheckClient,
  CheckClientError,
  type CheckClient,
  type CheckMetadata,
  type CompletedCheck,
} from '@ctr/github-app';

export type CheckPublicationStore = ReturnType<typeof createCheckPublicationStore>;
export type DispatchResult = {
  readonly publicationId: string;
  readonly headSha: string;
  readonly state:
    'published' | 'stale' | 'busy' | 'uncertain' | 'failed' | 'cancelled' | 'deferred';
  readonly remoteId?: number;
};
export class CheckDispatchError extends Error {
  constructor(readonly reason: 'invalid_payload' | 'database' | 'cancelled') {
    super(`Check dispatch ${reason}`);
    this.name = 'CheckDispatchError';
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new CheckDispatchError('invalid_payload');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, expected: string[]): void {
  if (
    Object.keys(value).length !== expected.length ||
    expected.some((key) => !Object.hasOwn(value, key))
  )
    throw new CheckDispatchError('invalid_payload');
}
/** The worker already sanitized its composer output. Sanitizing again would corrupt Markdown. */
export function validateCheckPayload(claim: CheckClaim): CompletedCheck {
  const value = object(claim.payload),
    output = object(value['output']);
  keys(value, ['name', 'head_sha', 'status', 'conclusion', 'output', 'external_id', 'details_url']);
  keys(output, ['title', 'summary', 'text']);
  if (
    value['name'] !== 'CompleteTech Review' ||
    value['head_sha'] !== claim.binding.headSha ||
    value['status'] !== 'completed' ||
    value['external_id'] !== claim.externalId ||
    !['success', 'failure', 'neutral', 'action_required'].includes(String(value['conclusion'])) ||
    typeof value['details_url'] !== 'string'
  )
    throw new CheckDispatchError('invalid_payload');
  try {
    const url = new URL(value['details_url']);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      url.href.length > 2048
    )
      throw new Error();
  } catch {
    throw new CheckDispatchError('invalid_payload');
  }
  for (const name of ['title', 'summary', 'text']) {
    const text = output[name];
    if (typeof text !== 'string' || Array.from(text).length > 65535 || (name === 'title' && !text))
      throw new CheckDispatchError('invalid_payload');
  }
  return structuredClone(value) as unknown as CompletedCheck;
}
function matches(remote: CheckMetadata, payload: CompletedCheck, claim: CheckClaim): boolean {
  return (
    Number.isSafeInteger(remote.id) &&
    remote.id > 0 &&
    remote.appId === claim.binding.appId &&
    remote.headSha === payload.head_sha &&
    remote.externalId === payload.external_id &&
    remote.name === payload.name &&
    remote.status === 'completed' &&
    remote.conclusion === payload.conclusion &&
    remote.detailsUrl === payload.details_url &&
    remote.output.title === payload.output.title &&
    remote.output.summary === payload.output.summary &&
    remote.output.text === payload.output.text
  );
}

/** Server-owned tenant/run references only. The CLI is a privileged operator, not an HTTP API. */
export function createCheckDispatcher(
  store: CheckPublicationStore,
  createClient: (binding: CheckClaim['binding']) => CheckClient = openCheckClient,
) {
  return async function dispatch(options: {
    tenantId: string;
    runId: string;
    detailsUrl: string;
    signal?: AbortSignal;
  }): Promise<DispatchResult> {
    const deadline = AbortSignal.timeout(60_000);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    let claim: CheckClaim | null;
    try {
      signal.throwIfAborted();
      const intent = await store.prepare({ ...options, signal });
      signal.throwIfAborted();
      if (intent.phase === 'published' && intent.remoteId !== null)
        return {
          publicationId: intent.publicationId,
          headSha: intent.binding.headSha,
          state: 'published',
          remoteId: intent.remoteId,
        };
      if (intent.phase === 'stale' || intent.phase === 'failed' || intent.phase === 'cancelled')
        return {
          publicationId: intent.publicationId,
          headSha: intent.binding.headSha,
          state: intent.phase,
        };
      claim = await store.claim({
        tenantId: options.tenantId,
        publicationId: intent.publicationId,
        signal,
      });
      if (!claim)
        return {
          publicationId: intent.publicationId,
          headSha: intent.binding.headSha,
          state: 'busy',
        };
    } catch {
      throw new CheckDispatchError(signal.aborted ? 'cancelled' : 'database');
    }
    const result = (state: DispatchResult['state'], remoteId?: number): DispatchResult => ({
      publicationId: claim.publicationId,
      headSha: claim.binding.headSha,
      state,
      ...(remoteId === undefined ? {} : { remoteId }),
    });
    // Cleanup records uncertainty without the aborted request signal. If even this
    // transaction fails, durable `sending` still allows reconciliation only.
    async function finish(outcome: Parameters<CheckPublicationStore['finish']>[1]): Promise<void> {
      try {
        await store.finish(claim!, outcome);
      } catch {
        throw new CheckDispatchError('database');
      }
    }
    if (!claim.authorityValid) {
      await finish({ kind: 'stale' });
      return result('stale');
    }
    let payload: CompletedCheck;
    try {
      payload = validateCheckPayload(claim);
    } catch {
      await finish({ kind: 'failed' });
      return result('failed');
    }
    let stage: 'before' | 'creating' | 'after' = 'before';
    try {
      signal.throwIfAborted();
      const client = createClient(claim.binding);
      if ((await client.getHead(signal)) !== claim.binding.headSha) {
        await finish({ kind: 'stale' });
        return result('stale');
      }
      const found = await client.listChecks(claim.externalId, signal);
      if (found.length > 1) {
        await finish({ kind: 'failed' });
        return result('failed');
      }
      let remote = found[0];
      if (remote) stage = 'after';
      if (!remote) {
        if (!claim.permitsCreate) {
          await finish({ kind: 'uncertain' });
          return result('uncertain');
        }
        signal.throwIfAborted();
        stage = 'creating';
        remote = await client.createCheck(payload, signal);
        stage = 'after';
      }
      if (!matches(remote, payload, claim)) {
        await finish({ kind: 'failed' });
        return result('failed');
      }
      // A create response alone is insufficient: independently read back the exact
      // app-owned check before recording completion. Reads never repeat POST.
      const confirmed = await client.getCheck(remote.id, signal);
      if (!matches(confirmed, payload, claim)) {
        await finish({ kind: 'failed' });
        return result('failed');
      }
      if ((await client.getHead(signal)) !== claim.binding.headSha) {
        await finish({ kind: 'stale' });
        return result('stale');
      }
      signal.throwIfAborted();
      await finish({ kind: 'published', remoteId: confirmed.id, remoteUrl: confirmed.url });
      // Cancellation while commit was pending must not produce command success.
      if (signal.aborted) return result('cancelled');
      return result('published', confirmed.id);
    } catch (error) {
      if (error instanceof CheckDispatchError && error.reason === 'database') throw error;
      if (error instanceof CheckClientError && error.reason === 'stale') {
        await finish({ kind: 'stale' });
        return result('stale');
      }
      if (
        error instanceof CheckClientError &&
        (error.reason === 'conflict' || (error.reason === 'rejected' && stage !== 'after'))
      ) {
        await finish({ kind: 'failed' });
        return result('failed');
      }
      if (error instanceof CheckClientError && error.reason === 'rate_limited') {
        await finish({
          kind: stage === 'after' ? 'uncertain' : 'rate_limited',
          retryAfterMs: error.retryAfterMs ?? 60_000,
        });
        return result('deferred');
      }
      if (stage === 'before' && claim.permitsCreate) {
        // No create call was invoked. Retrying a read failure cannot duplicate a write.
        await finish({ kind: 'not_sent', retryAfterMs: 1000 });
        return result(signal.aborted ? 'cancelled' : 'deferred');
      }
      await finish({ kind: 'uncertain' });
      return result(signal.aborted ? 'cancelled' : 'uncertain');
    }
  };
}
