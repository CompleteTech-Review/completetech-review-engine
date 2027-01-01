import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  PROVIDER_ERROR_KINDS,
  ProviderError,
  checkProviderRequest,
  ProviderUsageSchema,
  normalizeProviderError,
  parseStructuredOutput,
  validateProviderRequest,
  type ProviderCapabilities,
  type ProviderMessage,
  type ProviderRequest,
} from '../src/index.js';

const PROVIDER = 'fixture';
const FULL: ProviderCapabilities = { streaming: true, structuredOutput: true };
const TEXT_ONLY: ProviderCapabilities = { streaming: true, structuredOutput: false };
const NO_STREAM: ProviderCapabilities = { streaming: false, structuredOutput: true };

function thrownError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

function thrownKind(fn: () => unknown): string {
  const error = thrownError(fn);
  if (error === undefined) return 'no-error';
  return error instanceof ProviderError ? error.kind : 'not-a-provider-error';
}

const base: ProviderRequest<unknown> = {
  model: 'review-small',
  messages: [{ role: 'user', content: 'Summarize the change.' }],
};

describe('provider request validation', () => {
  it('accepts a well-formed request for invoke and stream', () => {
    expect(() => validateProviderRequest(PROVIDER, FULL, base, 'invoke')).not.toThrow();
    expect(() => validateProviderRequest(PROVIDER, FULL, base, 'stream')).not.toThrow();
  });

  it.each<[string, ProviderRequest<unknown>]>([
    ['a whitespace-only model alias', { ...base, model: '   ' }],
    ['a model alias with leading whitespace', { ...base, model: ' review-small' }],
    ['a model alias with trailing whitespace', { ...base, model: 'review-small\n' }],
    ['no messages', { ...base, messages: [] }],
    ['an unknown message role', { ...base, messages: [{ role: 'tool' as 'user', content: 'x' }] }],
    ['an empty message body', { ...base, messages: [{ role: 'user', content: '' }] }],
    ['a zero output budget', { ...base, maxOutputTokens: 0 }],
    ['a fractional output budget', { ...base, maxOutputTokens: 1.5 }],
  ])('rejects %s as invalid_request before any call', (_label, request) => {
    expect(thrownKind(() => validateProviderRequest(PROVIDER, FULL, request, 'invoke'))).toBe(
      'invalid_request',
    );
    expect(thrownKind(() => validateProviderRequest(PROVIDER, FULL, request, 'stream'))).toBe(
      'invalid_request',
    );
  });

  it('marks invalid_request as not retryable', () => {
    const error = thrownError(() =>
      validateProviderRequest(PROVIDER, FULL, { ...base, messages: [] }, 'invoke'),
    );
    expect((error as ProviderError).retryable).toBe(false);
  });

  it('rejects structured output on invoke when the adapter does not support it', () => {
    const request: ProviderRequest<{ ok: boolean }> = {
      ...base,
      structuredOutput: { name: 'verdict', schema: z.object({ ok: z.boolean() }) },
    };
    expect(thrownKind(() => validateProviderRequest(PROVIDER, TEXT_ONLY, request, 'invoke'))).toBe(
      'invalid_request',
    );
  });

  it('accepts readonly message arrays without copying them', () => {
    const messages: readonly ProviderMessage[] = [{ role: 'user', content: 'Review this.' }];
    const readonlyRequest: ProviderRequest<unknown> = { model: 'review-small', messages };
    expect(() => validateProviderRequest(PROVIDER, FULL, readonlyRequest, 'invoke')).not.toThrow();
    expect(() => validateProviderRequest(PROVIDER, FULL, readonlyRequest, 'stream')).not.toThrow();
  });
});

describe('structured output name', () => {
  const schema = z.object({ ok: z.boolean() });

  it.each<[string, unknown]>([
    ['a missing name', { schema }],
    ['an empty name', { name: '', schema }],
    ['a non-string name', { name: 42, schema }],
    ['a null name', { name: null, schema }],
    ['an object name', { name: { value: 'verdict' }, schema }],
    ['a null structured output', null],
  ])('rejects %s as invalid_request on invoke', (_label, structuredOutput) => {
    const request = { ...base, structuredOutput } as unknown as ProviderRequest<unknown>;
    expect(thrownKind(() => validateProviderRequest(PROVIDER, FULL, request, 'invoke'))).toBe(
      'invalid_request',
    );
  });

  it('rejects a bad name before the schema is inspected', () => {
    const inspected = vi.fn();
    const probed = new Proxy(schema, {
      get(target, key, receiver) {
        inspected(key);
        return Reflect.get(target, key, receiver);
      },
      getOwnPropertyDescriptor(target, key) {
        inspected(key);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });

    for (const name of ['', 42]) {
      const request = {
        ...base,
        structuredOutput: { name, schema: probed },
      } as unknown as ProviderRequest<unknown>;
      expect(thrownKind(() => validateProviderRequest(PROVIDER, FULL, request, 'invoke'))).toBe(
        'invalid_request',
      );
    }
    expect(inspected).not.toHaveBeenCalled();

    // Control: a valid name reaches schema compilation, so the probe does observe it.
    validateProviderRequest(
      PROVIDER,
      FULL,
      { ...base, structuredOutput: { name: 'verdict', schema: probed } },
      'invoke',
    );
    expect(inspected).toHaveBeenCalled();
  });

  it('reports the rejection as a normalized error that does not echo the name', () => {
    const request = {
      ...base,
      structuredOutput: { name: { value: 'SENTINEL-NAME-VALUE' }, schema },
    } as unknown as ProviderRequest<unknown>;

    const error = thrownError(() => validateProviderRequest(PROVIDER, FULL, request, 'invoke'));

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).toBe('fixture call failed: invalid_request');
    expect(JSON.stringify(error)).not.toContain('SENTINEL-NAME-VALUE');
  });

  /** A request whose structured output getter returns the names in order, then the last one. */
  function requestReadingNames(names: readonly unknown[]): {
    request: ProviderRequest<unknown>;
    reads: () => number;
  } {
    const schema = z.object({ ok: z.boolean() });
    let reads = 0;
    const shell = { ...base };
    Object.defineProperty(shell, 'structuredOutput', {
      enumerable: true,
      get() {
        const name = names[Math.min(reads, names.length - 1)];
        reads += 1;
        return { name, schema };
      },
    });
    return { request: shell as ProviderRequest<unknown>, reads: () => reads };
  }

  it('reads the structured output once, so a later read cannot change what was checked', () => {
    const { request, reads } = requestReadingNames(['verdict', '']);

    expect(() => validateProviderRequest(PROVIDER, FULL, request, 'invoke')).not.toThrow();
    expect(reads()).toBe(1);
  });

  it('rejects a structured output whose first read is empty, whatever later reads say', () => {
    const { request, reads } = requestReadingNames(['', 'verdict']);

    expect(thrownKind(() => validateProviderRequest(PROVIDER, FULL, request, 'invoke'))).toBe(
      'invalid_request',
    );
    expect(reads()).toBe(1);
  });

  it('returns the name it checked, taken from that same single read', () => {
    const { request, reads } = requestReadingNames(['verdict', '']);

    const checked = checkProviderRequest(PROVIDER, FULL, request, 'invoke');

    expect(checked?.name).toBe('verdict');
    expect(reads()).toBe(1);
    expect(Object.isFrozen(checked)).toBe(true);
  });

  it.each([
    'verdict',
    ' verdict ',
    'Verdict',
    'verdicté-🙂',
    // No whitespace policy is defined, so a whitespace-only name is still a non-empty string.
    '   ',
    'a'.repeat(512),
  ])('accepts the name %j as written, without trimming or pattern checks', (name) => {
    expect(() =>
      validateProviderRequest(
        PROVIDER,
        FULL,
        { ...base, structuredOutput: { name, schema } },
        'invoke',
      ),
    ).not.toThrow();
  });
});

describe('stream request validation', () => {
  it('rejects every stream request when the adapter does not stream', () => {
    expect(thrownKind(() => validateProviderRequest(PROVIDER, NO_STREAM, base, 'stream'))).toBe(
      'invalid_request',
    );
  });

  it('still allows invoke on an adapter that does not stream', () => {
    expect(thrownKind(() => validateProviderRequest(PROVIDER, NO_STREAM, base, 'invoke'))).toBe(
      'no-error',
    );
  });

  it('rejects a runtime structuredOutput field on stream, even when structured output is supported', () => {
    const request: ProviderRequest<{ ok: boolean }> = {
      ...base,
      structuredOutput: { name: 'verdict', schema: z.object({ ok: z.boolean() }) },
    };
    expect(thrownKind(() => validateProviderRequest(PROVIDER, FULL, request, 'stream'))).toBe(
      'invalid_request',
    );
  });
});

describe('normalized provider errors', () => {
  it.each<[string, unknown, string, boolean, number | undefined]>([
    ['HTTP 429', { status: 429 }, 'rate_limited', true, 429],
    ['HTTP 503', { status: 503 }, 'unavailable', true, 503],
    ['HTTP 504', { status: 504 }, 'timeout', true, 504],
    ['HTTP 408', { statusCode: 408 }, 'timeout', true, 408],
    ['HTTP 401', { status: 401 }, 'authentication', false, 401],
    ['HTTP 403', { status: 403 }, 'authentication', false, 403],
    ['HTTP 400', { status: 400 }, 'invalid_request', false, 400],
    ['HTTP 413', { status: 413 }, 'invalid_request', false, 413],
    [
      'an error code of rate_limit_exceeded',
      { code: 'rate_limit_exceeded' },
      'rate_limited',
      true,
      undefined,
    ],
    [
      'an error type of overloaded_error',
      { type: 'overloaded_error' },
      'unavailable',
      true,
      undefined,
    ],
    [
      'a content policy code',
      { status: 400, code: 'content_policy_violation' },
      'content_filtered',
      false,
      400,
    ],
    [
      'an insufficient quota code on a 429',
      { status: 429, code: 'insufficient_quota' },
      'quota_exhausted',
      false,
      429,
    ],
    ['a socket timeout code', { code: 'ETIMEDOUT' }, 'timeout', true, undefined],
    ['a connection reset code', { code: 'ECONNRESET' }, 'unavailable', true, undefined],
    ['an undici connect timeout', { code: 'UND_ERR_CONNECT_TIMEOUT' }, 'timeout', true, undefined],
    ['an undici headers timeout', { code: 'UND_ERR_HEADERS_TIMEOUT' }, 'timeout', true, undefined],
    ['an undici body timeout', { code: 'UND_ERR_BODY_TIMEOUT' }, 'timeout', true, undefined],
    ['an undici socket error', { code: 'UND_ERR_SOCKET' }, 'unavailable', true, undefined],
    ['an undici closed connection', { code: 'UND_ERR_CLOSED' }, 'unavailable', true, undefined],
    ['a TimeoutError name', { name: 'TimeoutError' }, 'timeout', true, undefined],
    ['an AbortError name', { name: 'AbortError' }, 'cancelled', false, undefined],
    ['an unrecognized object', { message: 'something odd' }, 'unknown', false, undefined],
    ['a thrown string', 'boom', 'unknown', false, undefined],
    ['null', null, 'unknown', false, undefined],
  ])('maps %s', (_label, raw, kind, retryable, statusCode) => {
    const normalized = normalizeProviderError(PROVIDER, raw);
    expect(normalized).toBeInstanceOf(ProviderError);
    expect(normalized.kind).toBe(kind);
    expect(normalized.retryable).toBe(retryable);
    expect(normalized.statusCode).toBe(statusCode);
    expect(normalized.provider).toBe(PROVIDER);
  });

  it('keeps every taxonomy kind out of the retry set except the three transient ones', () => {
    const retryable = PROVIDER_ERROR_KINDS.filter(
      (kind) => new ProviderError({ kind, provider: PROVIDER }).retryable,
    );
    expect(retryable.sort()).toEqual(['rate_limited', 'timeout', 'unavailable']);
  });

  it('prefers an explicit error code over the HTTP status', () => {
    const normalized = normalizeProviderError(PROVIDER, {
      status: 500,
      code: 'content_filter',
    });
    expect(normalized.kind).toBe('content_filtered');
    expect(normalized.retryable).toBe(false);
  });

  it('returns an existing ProviderError unchanged', () => {
    const original = new ProviderError({ kind: 'timeout', provider: PROVIDER });
    expect(normalizeProviderError('other', original)).toBe(original);
  });

  it('classifies a Node fetch transport failure through its cause', () => {
    const transport = Object.assign(new Error('connect ECONNREFUSED 10.0.0.7:443'), {
      code: 'ECONNREFUSED',
    });
    const fetchFailed = new TypeError('fetch failed', { cause: transport });

    const normalized = normalizeProviderError(PROVIDER, fetchFailed);

    expect(normalized.kind).toBe('unavailable');
    expect(normalized.retryable).toBe(true);
  });

  it('classifies an undici timeout nested two causes deep', () => {
    const inner = Object.assign(new Error('headers timeout'), {
      code: 'UND_ERR_HEADERS_TIMEOUT',
    });
    const wrapped = new TypeError('fetch failed', {
      cause: new Error('request failed', { cause: inner }),
    });

    expect(normalizeProviderError(PROVIDER, wrapped).kind).toBe('timeout');
  });

  it('leaves a generic fetch failure with no classifiable cause as unknown', () => {
    const generic = new TypeError('fetch failed', { cause: new Error('something else') });

    const normalized = normalizeProviderError(PROVIDER, generic);

    expect(normalized.kind).toBe('unknown');
    expect(normalized.retryable).toBe(false);
  });

  it('finds a classifiable code within the cause depth limit', () => {
    const withinLimit = { cause: { cause: { cause: { status: 429 } } } };
    expect(normalizeProviderError(PROVIDER, withinLimit).kind).toBe('rate_limited');
  });

  it('stops following causes beyond the depth limit', () => {
    const beyondLimit = { cause: { cause: { cause: { cause: { status: 429 } } } } };
    expect(normalizeProviderError(PROVIDER, beyondLimit).kind).toBe('unknown');
  });

  it('terminates on a cyclic cause chain without a classification', () => {
    const loop: Record<string, unknown> = { message: 'loop' };
    loop.cause = loop;

    const normalized = normalizeProviderError(PROVIDER, loop);

    expect(normalized.kind).toBe('unknown');
  });

  it('returns a ProviderError found inside a cause unchanged', () => {
    const inner = new ProviderError({ kind: 'timeout', provider: 'inner' });
    expect(normalizeProviderError(PROVIDER, new Error('outer', { cause: inner }))).toBe(inner);
  });

  it('never copies raw provider text, including text carried on a cause', () => {
    const secret = 'SENTINEL-RAW-TEXT-DO-NOT-COPY';
    const normalized = normalizeProviderError(PROVIDER, {
      status: 401,
      message: `invalid key ${secret}`,
      code: 'invalid_api_key',
      cause: new Error(`host 10.0.0.9 said ${secret}`),
    });
    expect(normalized.message).not.toContain(secret);
    expect(normalized.message).toBe('fixture call failed: authentication');
    expect(JSON.stringify(normalized)).not.toContain(secret);
    expect(String(normalized.stack ?? '')).not.toContain(secret);
  });

  it('never copies cause text from a transport failure', () => {
    const secret = 'SENTINEL-TRANSPORT-HOST';
    const transport = Object.assign(new Error(`connect to ${secret} refused`), {
      code: 'ECONNREFUSED',
    });
    const normalized = normalizeProviderError(
      PROVIDER,
      new TypeError('fetch failed', { cause: transport }),
    );
    expect(normalized.message).not.toContain(secret);
    expect(JSON.stringify(normalized)).not.toContain(secret);
  });
});

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

async function rejectionKind(promise: Promise<unknown>): Promise<string> {
  const error = await rejectionOf(promise);
  if (error === undefined) return 'no-error';
  return error instanceof ProviderError ? error.kind : 'not-a-provider-error';
}

describe('hostile error inspection', () => {
  it('discards a throwing getter instead of rethrowing the raw error', () => {
    const secret = 'SENTINEL-GETTER-TEXT';
    const hostile = {
      get status(): number {
        throw new Error(`getter ${secret}`);
      },
    };

    const normalized = normalizeProviderError(PROVIDER, hostile);

    expect(normalized).toBeInstanceOf(ProviderError);
    expect(normalized.kind).toBe('unknown');
    expect(JSON.stringify(normalized)).not.toContain(secret);
  });

  it('ends the walk as unknown when a cause getter throws', () => {
    const hostile = {
      get cause(): unknown {
        throw new Error('cause getter');
      },
    };

    expect(normalizeProviderError(PROVIDER, hostile).kind).toBe('unknown');
  });

  it('discards a Proxy whose traps throw', () => {
    const secret = 'SENTINEL-PROXY-TEXT';
    const trap = (): never => {
      throw new Error(secret);
    };
    const hostile = new Proxy(
      {},
      {
        get: trap,
        has: trap,
        ownKeys: trap,
        getOwnPropertyDescriptor: trap,
        getPrototypeOf: trap,
      },
    );

    const normalized = normalizeProviderError(PROVIDER, hostile);

    expect(normalized.kind).toBe('unknown');
    expect(JSON.stringify(normalized)).not.toContain(secret);
  });
});

describe('structured output parsing', () => {
  const verdict = z.object({ decision: z.enum(['approve', 'block']), score: z.number() });

  it('returns the validated value for conforming JSON', async () => {
    await expect(
      parseStructuredOutput(PROVIDER, verdict, '{"decision":"block","score":0.9}'),
    ).resolves.toEqual({ decision: 'block', score: 0.9 });
  });

  it('reports output_invalid for text that is not JSON, without echoing it', async () => {
    const modelText = 'I think this is fine, here is prose';
    const error = await rejectionOf(parseStructuredOutput(PROVIDER, verdict, modelText));
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('output_invalid');
    expect((error as ProviderError).message).not.toContain('prose');
  });

  it('reports output_invalid when JSON does not match the schema', async () => {
    expect(
      await rejectionKind(
        parseStructuredOutput(PROVIDER, verdict, '{"decision":"maybe","score":1}'),
      ),
    ).toBe('output_invalid');
  });

  it('validates supported nested declarations and ignores overridden parsing methods', async () => {
    const schema = z.object({
      values: z.array(z.string().nullable()).optional(),
      flag: z.boolean(),
      tag: z.literal('ok'),
    });
    schema.safeParse = () => {
      throw new Error('caller parser ran');
    };
    await expect(
      parseStructuredOutput(
        PROVIDER,
        schema,
        '{"values":[null,"x"],"flag":true,"tag":"ok","extra":1}',
      ),
    ).resolves.toEqual({ values: [null, 'x'], flag: true, tag: 'ok' });
    expect(
      await rejectionKind(parseStructuredOutput(PROVIDER, schema, '{"flag":1,"tag":"ok"}')),
    ).toBe('output_invalid');
  });

  it('accepts object shapes materialized by ordinary Zod use', async () => {
    const parsed = z.object({ value: z.string() });
    parsed.parse({ value: 'x' });
    const inspected = z.object({ value: z.string() });
    void inspected.shape;
    const converted = z.object({ value: z.string() });
    z.toJSONSchema(converted);
    const inner = z.object({ value: z.string() });
    inner.parse({ value: 'x' });
    const nested = z.object({ first: inner, second: inner });
    for (const schema of [parsed, inspected, converted]) {
      await expect(parseStructuredOutput(PROVIDER, schema, '{"value":"x"}')).resolves.toEqual({
        value: 'x',
      });
      expect(await rejectionKind(parseStructuredOutput(PROVIDER, schema, '{"value":1}'))).toBe(
        'output_invalid',
      );
    }
    await expect(
      parseStructuredOutput(PROVIDER, nested, '{"first":{"value":"x"},"second":{"value":"y"}}'),
    ).resolves.toEqual({ first: { value: 'x' }, second: { value: 'y' } });
  });

  it('accepts an owned schema after JSON Schema conversion', async () => {
    const schema = z.object({ value: z.string() });
    const compiled = validateProviderRequest(
      PROVIDER,
      FULL,
      {
        model: 'm',
        messages: [{ role: 'user', content: 'x' }],
        structuredOutput: { name: 'value', schema },
      },
      'invoke',
    );
    expect(compiled).toBeDefined();
    if (!compiled) throw new Error('missing compiled schema');
    z.toJSONSchema(compiled);
    await expect(parseStructuredOutput(PROVIDER, compiled, '{"value":"x"}')).resolves.toEqual({
      value: 'x',
    });
  });

  it('accepts declarative object helpers with empty checks', async () => {
    const base = z.object({ value: z.string(), flag: z.boolean() });
    const cases = [
      [base.pick({ value: true }), '{"value":"x"}', { value: 'x' }],
      [base.omit({ flag: true }), '{"value":"x"}', { value: 'x' }],
      [base.partial(), '{}', {}],
      [base.partial().required(), '{"value":"x","flag":true}', { value: 'x', flag: true }],
    ] as const;
    for (const [schema, text, expected] of cases) {
      await expect(parseStructuredOutput<unknown>(PROVIDER, schema, text)).resolves.toEqual(
        expected,
      );
    }
    expect(
      await rejectionKind(parseStructuredOutput(PROVIDER, base.partial().required(), '{}')),
    ).toBe('output_invalid');
  });

  it('rejects excessive schema depth and checks', async () => {
    let schema: z.ZodType = z.string();
    for (let i = 0; i < 34; i++) schema = schema.optional();
    expect(await rejectionKind(parseStructuredOutput(PROVIDER, schema, '"ok"'))).toBe(
      'invalid_request',
    );
    expect(await rejectionKind(parseStructuredOutput(PROVIDER, z.string().min(1), '"ok"'))).toBe(
      'invalid_request',
    );
  });

  it('rejects getter-backed object properties without invoking them', async () => {
    let calls = 0;
    const shape = Object.defineProperty({}, 'field', {
      enumerable: true,
      get() {
        calls++;
        return z.string();
      },
    });
    const schema = z.object(shape);
    expect(await rejectionKind(parseStructuredOutput(PROVIDER, schema, '{}'))).toBe(
      'invalid_request',
    );
    expect(calls).toBe(0);
  });

  it('rejects callback schemas before evaluating them', async () => {
    const callback = vi.fn(() => true);
    expect(
      await rejectionKind(parseStructuredOutput(PROVIDER, z.string().refine(callback), '"ok"')),
    ).toBe('invalid_request');
    expect(callback).not.toHaveBeenCalled();
  });
});

describe('async schema rejection in a separate process', () => {
  it('rejects unsafe compositions before callbacks run without leaking model text', () => {
    const sourceUrl = new URL('../dist/provider.js', import.meta.url).href;
    const packageRoot = fileURLToPath(new URL('..', import.meta.url));
    const script = `
      import { z } from 'zod';
      import { parseStructuredOutput } from ${JSON.stringify(sourceUrl)};
      const secret = 'SENTINEL-SUBPROCESS-OUTPUT';
      let calls = 0;
      const asyncReject = async value => { calls++; await Promise.resolve(); throw Error(value); };
      const syncThrow = value => { calls++; throw Error(value); };
      const a = () => z.string().refine(asyncReject);
      const b = () => z.string().refine(syncThrow);
      const schemas = [
        a().refine(asyncReject), a().refine(syncThrow),
        z.object({ first: a(), second: b() }),
        z.array(a().refine(syncThrow)),
        z.array(z.union([a(), b()])),
        z.string().superRefine(asyncReject).superRefine(asyncReject),
        z.object({ first: a(), second: z.string().transform(syncThrow) }),
      ];
      for (const schema of schemas) {
        try { await parseStructuredOutput('fixture', schema, JSON.stringify({ first: secret, second: secret })); process.exitCode = 2; }
        catch (error) { if (error.kind !== 'invalid_request') process.exitCode = 3; }
      }
      await new Promise(resolve => setTimeout(resolve, 50));
      if (calls !== 0) process.exitCode = 4;
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: packageRoot,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain('SENTINEL');
  });
});

describe('provider usage', () => {
  it('accepts non-negative integer token counts and rejects others', () => {
    expect(ProviderUsageSchema.safeParse({ inputTokens: 10, outputTokens: 0 }).success).toBe(true);
    expect(ProviderUsageSchema.safeParse({ inputTokens: -1, outputTokens: 0 }).success).toBe(false);
    expect(ProviderUsageSchema.safeParse({ inputTokens: 1.5, outputTokens: 0 }).success).toBe(
      false,
    );
    expect(
      ProviderUsageSchema.safeParse({ inputTokens: 1, outputTokens: 1, extra: 1 }).success,
    ).toBe(false);
  });
});
