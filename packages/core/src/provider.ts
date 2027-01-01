import { z } from 'zod';
import { checkStructuredJsonMemberUniqueness } from './structured-json-member-uniqueness.js';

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

/** Declarative JSON schemas only; unsupported Zod effects and checks are invalid requests. */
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
  /** Register pending work before the call settles, including cleanup that outlives the result. */
  readonly trackCompletion?: (work: Promise<unknown>) => void;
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
 * A structured output after validation: the name, read once, and the compiled schema.
 * Callers that key or send the request use these values, not a second read of the request.
 */
export interface CheckedStructuredOutput<T = unknown> {
  readonly name: string;
  readonly schema: z.ZodType<T, unknown>;
}

/**
 * Reject a request the adapter cannot send. Runs before any call, so a malformed or
 * unsupported request never reaches a vendor, and before any fixture or respond hook.
 *
 * - `invoke` rejects `structuredOutput` when the adapter lacks that capability. It also
 *   rejects a structured output whose `name` is not a non-empty string.
 * - `stream` rejects any request when the adapter lacks streaming, and rejects
 *   `structuredOutput` on every adapter. The stream request type has no such field,
 *   so a runtime value is a caller error and is never silently ignored.
 *
 * Returns the compiled schema. `checkProviderRequest` applies the same rules and returns
 * the checked name with it.
 */
export function validateProviderRequest<T>(
  provider: string,
  capabilities: ProviderCapabilities,
  request: ProviderRequest<T>,
  operation: ProviderOperation,
): z.ZodType<T, unknown> | undefined {
  return checkProviderRequest(provider, capabilities, request, operation)?.schema;
}

/**
 * Validate a request exactly as `validateProviderRequest` does, and return the checked
 * structured output. `request.structuredOutput` is read once, and that read supplies both
 * the name check and the compiled schema, so a getter that returns different values on
 * later reads cannot slip a different name past the check.
 */
export function checkProviderRequest<T>(
  provider: string,
  capabilities: ProviderCapabilities,
  request: ProviderRequest<T>,
  operation: ProviderOperation,
): CheckedStructuredOutput<T> | undefined {
  const base = ProviderRequestBaseSchema.safeParse({
    model: request.model,
    messages: request.messages,
    maxOutputTokens: request.maxOutputTokens,
  });
  if (!base.success) {
    throw new ProviderError({ kind: 'invalid_request', provider });
  }

  const structured = request.structuredOutput;
  const requestsStructuredOutput = structured !== undefined;
  if (operation === 'stream') {
    if (!capabilities.streaming || requestsStructuredOutput) {
      throw new ProviderError({ kind: 'invalid_request', provider });
    }
    return;
  }
  if (requestsStructuredOutput && !capabilities.structuredOutput) {
    throw new ProviderError({ kind: 'invalid_request', provider });
  }
  if (structured === undefined) return undefined;
  const name = readStructuredOutputName(provider, structured);
  return Object.freeze({ name, schema: compileStructuredSchema(provider, structured.schema) });
}

/**
 * Read a structured output's name, once, and require a non-empty string. The name is
 * checked as written: it is not trimmed, and no pattern or whitespace policy is applied,
 * so the declared bytes are the bytes the prompt identity uses. A missing, empty or
 * non-string name, or a structured output that is not an object, is an `invalid_request`.
 * It is rejected before the schema is compiled, before a fixture is looked up and before a
 * responder runs.
 *
 * The request is read without a safety net, as the rest of the port reads it. A throwing
 * getter on the request is a caller bug, not a provider failure.
 */
function readStructuredOutputName(provider: string, structured: unknown): string {
  const name =
    typeof structured === 'object' && structured !== null
      ? (structured as { readonly name?: unknown }).name
      : undefined;
  if (typeof name !== 'string' || name.length === 0) {
    throw new ProviderError({ kind: 'invalid_request', provider });
  }
  return name;
}

/** Compile a bounded declaration into an owned schema, without invoking schema callbacks. */
function compileStructuredSchema<T>(
  provider: string,
  schema: z.ZodType<T, unknown>,
): z.ZodType<T, unknown> {
  const active = new Set<object>();
  let nodes = 0;
  const data = (object: unknown, key: string): unknown => {
    if ((typeof object !== 'object' && typeof object !== 'function') || object === null) throw 0;
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor || !('value' in descriptor)) throw 0;
    return descriptor.value as unknown;
  };
  const compile = (input: unknown, depth: number): z.ZodType => {
    if (
      depth > 32 ||
      ++nodes > 1000 ||
      typeof input !== 'object' ||
      input === null ||
      active.has(input)
    )
      throw 0;
    active.add(input);
    try {
      const def = data(data(input, '_zod'), 'def');
      const type = data(def, 'type');
      if (typeof type !== 'string') throw 0;
      const keys: Record<string, string[]> = {
        string: [],
        number: [],
        boolean: [],
        null: [],
        literal: ['values'],
        enum: ['entries'],
        array: ['element'],
        object: ['shape'],
        optional: ['innerType'],
        nullable: ['innerType'],
        nonoptional: ['innerType'],
      };
      const allowed = keys[type];
      if (
        !allowed ||
        Reflect.ownKeys(def as object).some(
          (key) =>
            typeof key !== 'string' ||
            (key !== 'type' && key !== 'checks' && !allowed.includes(key)),
        )
      )
        throw 0;
      if (Object.hasOwn(def as object, 'checks')) {
        const checks = data(def, 'checks');
        if (!Array.isArray(checks) || data(checks, 'length') !== 0) throw 0;
      }
      switch (type) {
        case 'string':
          return z.string();
        case 'number':
          return z.number();
        case 'boolean':
          return z.boolean();
        case 'null':
          return z.null();
        case 'literal': {
          const values = data(def, 'values');
          if (!Array.isArray(values) || values.length !== 1) throw 0;
          const value = data(values, '0');
          if (
            value !== null &&
            typeof value !== 'string' &&
            typeof value !== 'boolean' &&
            (typeof value !== 'number' || !Number.isFinite(value))
          )
            throw 0;
          return z.literal(value as string | number | boolean | null);
        }
        case 'enum': {
          const entries = data(def, 'entries');
          if (typeof entries !== 'object' || entries === null) throw 0;
          const names = Reflect.ownKeys(entries);
          if (!names.length || names.some((key) => typeof key !== 'string')) throw 0;
          const values = names.map((key) => data(entries, key as string));
          if (values.some((value) => typeof value !== 'string')) throw 0;
          return z.enum(values as string[]);
        }
        case 'array':
          return z.array(compile(data(def, 'element'), depth + 1));
        case 'optional':
          return compile(data(def, 'innerType'), depth + 1).optional();
        case 'nullable':
          return compile(data(def, 'innerType'), depth + 1).nullable();
        case 'nonoptional':
          return compile(data(def, 'innerType'), depth + 1).nonoptional();
        case 'object': {
          const shapeDescriptor = Object.getOwnPropertyDescriptor(def as object, 'shape');
          if (!shapeDescriptor) throw 0;
          const shape: unknown =
            'value' in shapeDescriptor
              ? shapeDescriptor.value
              : shapeDescriptor.get && !shapeDescriptor.set
                ? data(shapeDescriptor.get, 'raw')
                : undefined;
          if (typeof shape !== 'object' || shape === null) throw 0;
          const prototype = Object.getPrototypeOf(shape) as unknown;
          if (prototype !== Object.prototype && prototype !== null) throw 0;
          const result: Record<string, z.ZodType> = Object.create(null) as Record<
            string,
            z.ZodType
          >;
          for (const key of Reflect.ownKeys(shape)) {
            if (typeof key !== 'string' || key === '__proto__') throw 0;
            result[key] = compile(data(shape, key), depth + 1);
          }
          return z.object(result);
        }
        default:
          throw 0;
      }
    } finally {
      active.delete(input);
    }
  };
  try {
    return compile(schema, 0) as z.ZodType<T, unknown>;
  } catch {
    throw new ProviderError({ kind: 'invalid_request', provider });
  }
}

/**
 * Parse model text as JSON and validate it against the requested schema.
 *
 * Unsupported declarations fail with `invalid_request` before evaluating callbacks.
 * Duplicate decoded object member names, excessive nesting depth, malformed JSON, and
 * validation failures produce `output_invalid` without model text.
 * The supported declarative subset is compiled into a fresh schema before parsing.
 */
export async function parseStructuredOutput<T>(
  provider: string,
  schema: z.ZodType<T, unknown>,
  text: string,
): Promise<T> {
  const compiled = compileStructuredSchema(provider, schema);
  const memberCheck = checkStructuredJsonMemberUniqueness(text);
  if (memberCheck === 'duplicate' || memberCheck === 'depth_exceeded') {
    throw new ProviderError({ kind: 'output_invalid', provider });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError({ kind: 'output_invalid', provider });
  }
  const evaluated = compiled.safeParse(parsed);
  if (!evaluated.success) {
    throw new ProviderError({ kind: 'output_invalid', provider });
  }
  return evaluated.data;
}
