import { z } from 'zod';

/**
 * Provider adapter port for model inference.
 *
 * This module is pure: it defines the request, response and streaming shapes that
 * every provider adapter implements, the normalized error taxonomy, and the shared
 * structured-output validation. Adapters that talk to a vendor belong in another
 * package. Nothing here performs I/O.
 */

export const ProviderMessageSchema = z
  .object({
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string().min(1),
  })
  .strict();
export type ProviderMessage = z.infer<typeof ProviderMessageSchema>;

export const ProviderUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
  })
  .strict();
export type ProviderUsage = z.infer<typeof ProviderUsageSchema>;

export const ProviderFinishReasonSchema = z.enum(['stop', 'length']);
export type ProviderFinishReason = z.infer<typeof ProviderFinishReasonSchema>;

/**
 * A model alias is non-empty and has no surrounding whitespace. The value is checked
 * as given and never rewritten, so the alias sent to a vendor is exactly the alias the
 * caller wrote.
 */
const ModelAliasSchema = z
  .string()
  .min(1)
  .refine((value) => value === value.trim(), {
    message: 'model alias must not have surrounding whitespace',
  });

/**
 * Fields shared by invocation and streaming. Declared `readonly` so callers can pass
 * frozen or shared message arrays without copying them.
 */
export interface ProviderRequestBase {
  readonly model: string;
  readonly messages: readonly ProviderMessage[];
  readonly maxOutputTokens?: number | undefined;
}

export const ProviderRequestBaseSchema: z.ZodType<ProviderRequestBase> = z
  .object({
    model: ModelAliasSchema,
    messages: z.array(ProviderMessageSchema).min(1),
    maxOutputTokens: z.number().int().positive().optional(),
  })
  .strict();

export interface StructuredOutputRequest<T> {
  readonly name: string;
  readonly schema: z.ZodType<T, unknown>;
}

export interface ProviderRequest<T = never> extends ProviderRequestBase {
  readonly structuredOutput?: StructuredOutputRequest<T>;
}

export type ProviderStreamRequest = ProviderRequestBase;

export interface ProviderCapabilities {
  readonly streaming: boolean;
  readonly structuredOutput: boolean;
}

export interface ProviderCallOptions {
  readonly signal?: AbortSignal;
}

export interface ProviderResponse<T = never> {
  readonly provider: string;
  readonly model: string;
  readonly text: string;
  /** Present only when the request asked for structured output. */
  readonly output: T | undefined;
  readonly finishReason: ProviderFinishReason;
  readonly usage: ProviderUsage;
}

/**
 * One event of a streamed invocation. A stream yields zero or more `text_delta`
 * events and then exactly one `completed` event. A failure is thrown from the
 * iterator as a `ProviderError` and no `completed` event follows it.
 */
export type ProviderStreamEvent =
  | { readonly type: 'text_delta'; readonly text: string }
  | {
      readonly type: 'completed';
      readonly finishReason: ProviderFinishReason;
      readonly usage: ProviderUsage;
    };

export interface ProviderAdapter {
  readonly provider: string;
  readonly capabilities: ProviderCapabilities;
  invoke<T = never>(
    request: ProviderRequest<T>,
    options?: ProviderCallOptions,
  ): Promise<ProviderResponse<T>>;
  stream(
    request: ProviderStreamRequest,
    options?: ProviderCallOptions,
  ): AsyncIterable<ProviderStreamEvent>;
}

export const PROVIDER_ERROR_KINDS = [
  'rate_limited',
  'quota_exhausted',
  'timeout',
  'unavailable',
  'authentication',
  'invalid_request',
  'content_filtered',
  'output_invalid',
  'cancelled',
  'unknown',
] as const;
export const ProviderErrorKindSchema = z.enum(PROVIDER_ERROR_KINDS);
export type ProviderErrorKind = z.infer<typeof ProviderErrorKindSchema>;

/**
 * Kinds a caller may retry. Retry policy (attempt limits and backoff) is owned by
 * the gateway, not by the adapter. Everything else is final for this request.
 * `quota_exhausted` is final: a spent quota does not recover on a retry.
 */
const RETRYABLE_KINDS: ReadonlySet<ProviderErrorKind> = new Set([
  'rate_limited',
  'timeout',
  'unavailable',
]);

export interface ProviderErrorInit {
  readonly kind: ProviderErrorKind;
  readonly provider: string;
  readonly statusCode?: number;
}

/**
 * A provider failure in the shared taxonomy.
 *
 * The message is built from the kind and provider only. Raw provider messages can
 * echo prompt or response text or credentials, so they are never copied into the
 * error, its `message` or its serialized form.
 */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly provider: string;
  readonly retryable: boolean;
  readonly statusCode: number | undefined;

  constructor(init: ProviderErrorInit) {
    super(`${init.provider} call failed: ${init.kind}`);
    this.name = 'ProviderError';
    this.kind = init.kind;
    this.provider = init.provider;
    this.retryable = RETRYABLE_KINDS.has(init.kind);
    this.statusCode = init.statusCode;
  }
}

/**
 * Error codes checked at every level of a cause chain. The Node 24 fetch and undici
 * codes are included because native `fetch` reports transport failures as
 * `TypeError('fetch failed')` with the real code on `cause`.
 */
const CODE_KINDS: ReadonlyMap<string, ProviderErrorKind> = new Map([
  ['rate_limit_exceeded', 'rate_limited'],
  ['insufficient_quota', 'quota_exhausted'],
  ['overloaded_error', 'unavailable'],
  ['invalid_api_key', 'authentication'],
  ['authentication_error', 'authentication'],
  ['permission_error', 'authentication'],
  ['invalid_request_error', 'invalid_request'],
  ['context_length_exceeded', 'invalid_request'],
  ['content_filter', 'content_filtered'],
  ['content_policy_violation', 'content_filtered'],
  ['ETIMEDOUT', 'timeout'],
  ['ESOCKETTIMEDOUT', 'timeout'],
  ['UND_ERR_CONNECT_TIMEOUT', 'timeout'],
  ['UND_ERR_HEADERS_TIMEOUT', 'timeout'],
  ['UND_ERR_BODY_TIMEOUT', 'timeout'],
  ['ECONNRESET', 'unavailable'],
  ['ECONNREFUSED', 'unavailable'],
  ['ENOTFOUND', 'unavailable'],
  ['EAI_AGAIN', 'unavailable'],
  ['UND_ERR_SOCKET', 'unavailable'],
  ['UND_ERR_CLOSED', 'unavailable'],
]);

/** How many `cause` links below the thrown value are inspected. Bounds the walk. */
const MAX_CAUSE_DEPTH = 3;

function kindForStatus(status: number): ProviderErrorKind | undefined {
  if (status === 401 || status === 403) return 'authentication';
  if (status === 400 || status === 404 || status === 409 || status === 413 || status === 422) {
    return 'invalid_request';
  }
  if (status === 408 || status === 504) return 'timeout';
  if (status === 429) return 'rate_limited';
  if (status >= 500 && status <= 599) return 'unavailable';
  return undefined;
}

interface LevelClassification {
  readonly kind: ProviderErrorKind;
  readonly statusCode: number | undefined;
}

/** Classify one level of an error. Returns `undefined` when this level says nothing. */
function classifyLevel(record: Record<string, unknown>): LevelClassification | undefined {
  const statusValue = record.status ?? record.statusCode;
  const status = typeof statusValue === 'number' ? statusValue : undefined;
  const statusCode = status !== undefined && status >= 100 && status <= 599 ? status : undefined;
  const code = typeof record.code === 'string' ? record.code : undefined;
  const type = typeof record.type === 'string' ? record.type : undefined;
  const name = typeof record.name === 'string' ? record.name : undefined;

  const kind =
    (code !== undefined ? CODE_KINDS.get(code) : undefined) ??
    (type !== undefined ? CODE_KINDS.get(type) : undefined) ??
    (status !== undefined ? kindForStatus(status) : undefined) ??
    (name === 'TimeoutError' ? 'timeout' : undefined) ??
    (name === 'AbortError' ? 'cancelled' : undefined);

  return kind === undefined ? undefined : { kind, statusCode };
}

/**
 * Map any thrown value from a provider SDK or transport into the shared taxonomy.
 *
 * The thrown value is checked first, then its `cause` chain up to `MAX_CAUSE_DEPTH`
 * links, and cycles are detected. At each level the precedence is: a known error
 * code, then an HTTP status, then the error name. If nothing matches, the result is
 * `unknown`. A `ProviderError` found anywhere in the chain is returned unchanged.
 * Messages from the thrown value and its causes are never copied. Reading a field can
 * run user code (a throwing getter or a Proxy trap). Any such throw ends the walk as
 * `unknown`, and the raw error is discarded rather than rethrown.
 */
export function normalizeProviderError(provider: string, error: unknown): ProviderError {
  try {
    return walkCauseChain(provider, error);
  } catch {
    return new ProviderError({ kind: 'unknown', provider });
  }
}

function walkCauseChain(provider: string, error: unknown): ProviderError {
  const seen = new Set<object>();
  let current: unknown = error;

  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    if (current instanceof ProviderError) return current;
    if (typeof current !== 'object' || current === null || seen.has(current)) break;
    seen.add(current);

    const record = current as Record<string, unknown>;
    const classified = classifyLevel(record);
    if (classified !== undefined) {
      return new ProviderError(
        classified.statusCode === undefined
          ? { kind: classified.kind, provider }
          : { kind: classified.kind, provider, statusCode: classified.statusCode },
      );
    }
    current = record.cause;
  }

  return new ProviderError({ kind: 'unknown', provider });
}

/**
 * The operation a request is about to perform. `stream` applies its own rules.
 */
export type ProviderOperation = 'invoke' | 'stream';

/**
 * Reject a request the adapter cannot send. Runs before any call, so a malformed or
 * unsupported request never reaches a vendor, and before any fixture or respond hook.
 *
 * - `invoke` rejects `structuredOutput` when the adapter lacks that capability.
 * - `stream` rejects any request when the adapter lacks streaming, and rejects
 *   `structuredOutput` on every adapter. The stream request type has no such field,
 *   so a runtime value is a caller error and is never silently ignored.
 */
export function validateProviderRequest(
  provider: string,
  capabilities: ProviderCapabilities,
  request: ProviderRequest<unknown>,
  operation: ProviderOperation,
): void {
  const base = ProviderRequestBaseSchema.safeParse({
    model: request.model,
    messages: request.messages,
    maxOutputTokens: request.maxOutputTokens,
  });
  if (!base.success) {
    throw new ProviderError({ kind: 'invalid_request', provider });
  }

  const requestsStructuredOutput = request.structuredOutput !== undefined;
  if (operation === 'stream') {
    if (!capabilities.streaming || requestsStructuredOutput) {
      throw new ProviderError({ kind: 'invalid_request', provider });
    }
    return;
  }
  if (requestsStructuredOutput && !capabilities.structuredOutput) {
    throw new ProviderError({ kind: 'invalid_request', provider });
  }
}

/**
 * Evaluate a schema to completion without letting it throw or reject.
 *
 * `safeParseAsync` is used for every schema, synchronous or not. It awaits each
 * refinement and transform it starts, so a promise that later rejects is always
 * observed here and never escapes as an unhandled rejection. Any throw or rejection
 * is reported as a failure, and the thrown value is dropped.
 */
async function evaluateSchema<T>(
  schema: z.ZodType<T, unknown>,
  value: unknown,
): Promise<{ readonly ok: true; readonly data: T } | { readonly ok: false }> {
  try {
    const result = await schema.safeParseAsync(value);
    return result.success ? { ok: true, data: result.data } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * Parse model text as JSON and validate it against the requested schema.
 *
 * Every failure is `output_invalid`: malformed JSON, a schema mismatch, and a schema
 * that throws or rejects while it is evaluated. The error keeps no message or cause from
 * the model text or the schema, so neither can leak into logs. Schemas may be
 * synchronous or asynchronous, and the evaluation is always awaited.
 */
export async function parseStructuredOutput<T>(
  provider: string,
  schema: z.ZodType<T, unknown>,
  text: string,
): Promise<T> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError({ kind: 'output_invalid', provider });
  }
  const evaluated = await evaluateSchema(schema, parsed);
  if (!evaluated.ok) {
    throw new ProviderError({ kind: 'output_invalid', provider });
  }
  return evaluated.data;
}
