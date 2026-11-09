import { z } from 'zod';

/**
 * Provider adapter port for model inference.
 *
 * This module is pure: it defines the request, response and streaming shapes that
 * every provider adapter implements, the normalized error taxonomy, and the shared
 * structured-output validation. Adapters that talk to a vendor belong in another
 * package. Nothing here performs I/O.
 */

const NonEmptyString = z.string().trim().min(1);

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

/** Fields shared by invocation and streaming. `model` is a validated model alias. */
export const ProviderRequestBaseSchema = z
  .object({
    model: NonEmptyString,
    messages: z.array(ProviderMessageSchema).min(1),
    maxOutputTokens: z.number().int().positive().optional(),
  })
  .strict();
export type ProviderRequestBase = z.infer<typeof ProviderRequestBaseSchema>;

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

const CODE_KINDS: ReadonlyMap<string, ProviderErrorKind> = new Map([
  ['rate_limit_exceeded', 'rate_limited'],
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
  ['ECONNRESET', 'unavailable'],
  ['ECONNREFUSED', 'unavailable'],
  ['ENOTFOUND', 'unavailable'],
  ['EAI_AGAIN', 'unavailable'],
]);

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

/**
 * Map any thrown value from a provider SDK or transport into the shared taxonomy.
 *
 * Precedence: a known error code, then an HTTP status, then the error name, then
 * `unknown`. A value that is already a `ProviderError` is returned unchanged.
 */
export function normalizeProviderError(provider: string, error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (typeof error !== 'object' || error === null) {
    return new ProviderError({ kind: 'unknown', provider });
  }

  const record = error as Record<string, unknown>;
  const statusValue = record.status ?? record.statusCode;
  const status = typeof statusValue === 'number' ? statusValue : undefined;
  const statusCode = status !== undefined && status >= 100 && status <= 599 ? status : undefined;
  const codeValue = typeof record.code === 'string' ? record.code : undefined;
  const typeValue = typeof record.type === 'string' ? record.type : undefined;
  const name = typeof record.name === 'string' ? record.name : undefined;

  const kind =
    (codeValue !== undefined ? CODE_KINDS.get(codeValue) : undefined) ??
    (typeValue !== undefined ? CODE_KINDS.get(typeValue) : undefined) ??
    (status !== undefined ? kindForStatus(status) : undefined) ??
    (name === 'TimeoutError' ? 'timeout' : undefined) ??
    (name === 'AbortError' ? 'cancelled' : undefined) ??
    'unknown';

  return new ProviderError(
    statusCode === undefined ? { kind, provider } : { kind, provider, statusCode },
  );
}

/**
 * Reject a request that the adapter cannot send. The check runs before any call,
 * so a malformed or unsupported request never reaches a vendor.
 */
export function validateProviderRequest(
  provider: string,
  capabilities: ProviderCapabilities,
  request: ProviderRequest<unknown>,
): void {
  const base = ProviderRequestBaseSchema.safeParse({
    model: request.model,
    messages: request.messages,
    maxOutputTokens: request.maxOutputTokens,
  });
  if (!base.success) {
    throw new ProviderError({ kind: 'invalid_request', provider });
  }
  if (request.structuredOutput !== undefined && !capabilities.structuredOutput) {
    throw new ProviderError({ kind: 'invalid_request', provider });
  }
}

/**
 * Parse model text as JSON and validate it against the requested schema. Failure is
 * `output_invalid`, and the message never includes the model text.
 */
export function parseStructuredOutput<T>(
  provider: string,
  schema: z.ZodType<T, unknown>,
  text: string,
): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError({ kind: 'output_invalid', provider });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new ProviderError({ kind: 'output_invalid', provider });
  }
  return result.data;
}
