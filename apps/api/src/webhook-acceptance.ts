import { createHash } from 'node:crypto';
import type { WebhookApp } from './webhook-protocol.js';

export interface WebhookAcceptanceRecord {
  readonly app: WebhookApp;
  /** Configured server App ID; never read from the payload or a header. */
  readonly appId: string;
  readonly deliveryId: string;
  readonly event: string;
  readonly contentType: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly rawBody: Buffer;
  readonly digest: string;
  readonly payload: Record<string, unknown>;
  readonly installationId: string;
  readonly repositoryId?: string;
  readonly keyGeneration: 'current' | 'previous';
}

export type WebhookStoredAcceptance =
  | { readonly kind: 'ready'; readonly referenceId: string; readonly queued: boolean }
  | { readonly kind: 'unmapped' }
  | { readonly kind: 'conflict' };

export interface WebhookAcceptanceStore {
  /** Resolve trusted binding, recheck it, insert-or-compare and COMMIT before returning. */
  accept(record: WebhookAcceptanceRecord, signal?: AbortSignal): Promise<WebhookStoredAcceptance>;
}

export interface VerifiedWebhookRequest {
  readonly app: WebhookApp;
  readonly rawBody: Buffer;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  /** Supplied by the HMAC verifier, never by an HTTP header. */
  readonly keyGeneration: 'current' | 'previous';
  readonly signal?: AbortSignal;
}

export type WebhookAcceptanceOutcome =
  | { readonly statusCode: 202; readonly outcome: 'queued' }
  | { readonly statusCode: 400; readonly outcome: 'invalid' }
  | { readonly statusCode: 409; readonly outcome: 'conflict' }
  | { readonly statusCode: 503; readonly outcome: 'unavailable' };

const UNAVAILABLE = { statusCode: 503, outcome: 'unavailable' } as const;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT = /^[a-z][a-z0-9_]{0,63}$/;
const BIGINT_MAX = 9_223_372_036_854_775_807n;
const RETAINED_METADATA = [
  'x-github-hook-id',
  'x-github-hook-installation-target-id',
  'x-github-hook-installation-target-type',
] as const;

/** Post-HMAC adapter. Calling this function does not itself establish authenticity. */
export function createWebhookAcceptance(options: {
  readonly appIds: Readonly<Record<WebhookApp, string>>;
  readonly store: WebhookAcceptanceStore;
  /** Must return true only after a matching queued-state transaction has committed. */
  readonly dispatch: (referenceId: string, signal?: AbortSignal) => Promise<boolean>;
}): (request: VerifiedWebhookRequest) => Promise<WebhookAcceptanceOutcome> {
  validateWebhookAppIds(options.appIds);
  return async (request) => {
    if (request.signal?.aborted) return UNAVAILABLE;
    const record = parseRecord(request, options.appIds[request.app]);
    if (record === 'tenantless') return UNAVAILABLE;
    if (!record) return { statusCode: 400, outcome: 'invalid' };
    try {
      const stored = await options.store.accept(record, request.signal);
      if (request.signal?.aborted) return UNAVAILABLE;
      if (stored.kind === 'unmapped') return UNAVAILABLE;
      if (stored.kind === 'conflict') return { statusCode: 409, outcome: 'conflict' };
      const queued = stored.queued || (await options.dispatch(stored.referenceId, request.signal));
      if (request.signal?.aborted || !queued) return UNAVAILABLE;
      return { statusCode: 202, outcome: 'queued' };
    } catch {
      // Neither provider errors nor parser/body/credential values reach HTTP or logs.
      return UNAVAILABLE;
    }
  };
}

export function validateWebhookAppIds(appIds: Readonly<Record<WebhookApp, string>>): void {
  for (const appId of [appIds.review, appIds.planner]) {
    if (typeof appId !== 'string' || positiveId(appId) !== appId)
      throw new Error('Invalid webhook App ID');
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function positiveId(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
  }
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value)) return undefined;
  return BigInt(value) <= BIGINT_MAX ? value : undefined;
}

function parseRecord(
  request: VerifiedWebhookRequest,
  appId: string,
): WebhookAcceptanceRecord | 'tenantless' | undefined {
  const deliveryId = request.headers['x-github-delivery'];
  const event = request.headers['x-github-event'];
  const originalContentType = request.headers['content-type'];
  if (
    typeof deliveryId !== 'string' ||
    !GUID.test(deliveryId) ||
    typeof event !== 'string' ||
    !EVENT.test(event) ||
    typeof originalContentType !== 'string' ||
    originalContentType.length > 128 ||
    /[^\x20-\x7e]/.test(originalContentType)
  )
    return undefined;
  const contentType = originalContentType.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json' && contentType !== 'application/x-www-form-urlencoded')
    return undefined;
  const headers: Record<string, string> = {
    'x-github-delivery': deliveryId.toLowerCase(),
    'x-github-event': event,
    'content-type': originalContentType,
  };
  for (const key of RETAINED_METADATA) {
    const value = request.headers[key];
    if (value === undefined) continue;
    if (
      typeof value !== 'string' ||
      value.length < 1 ||
      value.length > 128 ||
      /[^\x20-\x7e]/.test(value)
    )
      return undefined;
    headers[key] = value;
  }
  let payload: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(request.rawBody);
    if (contentType === 'application/json') payload = JSON.parse(text);
    else {
      // Reject extra fields before allocating URLSearchParams entries. An admitted
      // 25MB body containing tiny fields must not expand into millions of objects.
      if (text.includes('&')) return undefined;
      const form = new URLSearchParams(text);
      const entries = [...form.entries()];
      if (entries.length !== 1 || entries[0]?.[0] !== 'payload') return undefined;
      payload = JSON.parse(entries[0][1]);
    }
  } catch {
    return undefined;
  }
  if (!object(payload)) return undefined;
  // Control/bootstrap events require their own app-scoped durable inbox. A known
  // installation must not turn bootstrap into an accepted tenant delivery.
  if (
    event === 'ping' ||
    event === 'github_app_authorization' ||
    (event === 'installation' && payload.action === 'created')
  )
    return 'tenantless';
  if (payload.installation === undefined) return 'tenantless';
  if (!object(payload.installation)) return undefined;
  const installationId = positiveId(payload.installation.id);
  if (!installationId) return undefined;
  let repositoryId: string | undefined;
  if (payload.repository !== undefined) {
    if (!object(payload.repository)) return undefined;
    repositoryId = positiveId(payload.repository.id);
    if (!repositoryId) return undefined;
  }
  return {
    app: request.app,
    appId,
    deliveryId: deliveryId.toLowerCase(),
    event,
    contentType,
    headers,
    rawBody: request.rawBody,
    digest: createHash('sha256').update(request.rawBody).digest('hex'),
    payload,
    installationId,
    ...(repositoryId === undefined ? {} : { repositoryId }),
    keyGeneration: request.keyGeneration,
  };
}
