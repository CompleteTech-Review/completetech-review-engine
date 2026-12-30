import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderErrorKind,
} from '@ctr/core';
import type {
  ModelRegistryStore,
  RegistryActivationReview,
  RegistryConnectionRecord,
  RegistryModelReference,
  RegistrySelection,
} from '@ctr/db';
import { MockProviderAdapter, ReviewFindingsSchema, type ReviewFindingSpecs } from '@ctr/review';
import {
  RegistryRuntime,
  RegistryRuntimeError,
  type ApprovedRegistryProvider,
  type RegistryInvocation,
  type RegistryProviderCallContext,
} from '../src/runtime.js';
import { createAnthropicRegistryRuntime } from '../src/anthropic-runtime.js';
import { runRegistryOperator } from '../src/operator-command.js';
import { tenantCredentialResolver } from '../src/tenant-credential.js';

const TENANT = '10000000-0000-4000-8000-000000000001';
const OTHER_TENANT = '10000000-0000-4000-8000-000000000002';
const CONNECTION = '20000000-0000-4000-8000-000000000001';
const MODEL = '30000000-0000-4000-8000-000000000001';
const REFERENCE = { modelId: MODEL, modelVersion: 3 } as const;
const SECRET = 'vault-secret-canary-do-not-expose';
const PLAIN: RegistryInvocation = {
  promptCompatibility: 'plain-text/v1',
  messages: [{ role: 'user', content: 'Synthetic review request' }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function selection(): RegistrySelection {
  return {
    activationReview: null,
    connection: {
      id: CONNECTION,
      version: 2,
      providerId: 'mock',
      providerFingerprint: `sha256:${createHash('sha256').update('ctr-independent-provider/v1:mock').digest('hex')}`,
      endpointOrigin: 'mock://local',
      vaultReference: 'vault://synthetic/mock',
      enabled: true,
      revoked: false,
    },
    model: {
      id: MODEL,
      version: 3,
      connectionId: CONNECTION,
      connectionVersion: 2,
      modelAlias: 'registered-review-model',
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 2048,
      maxOutputTokens: 64,
      promptCompatibility: 'plain-text/v1',
      enabled: true,
      health: {
        status: 'healthy',
        checkedAt: new Date(Date.now() - 1000).toISOString(),
        validUntil: new Date(Date.now() + 60_000).toISOString(),
      },
    },
  };
}

function harness(initial: RegistrySelection | undefined = selection(), timeoutMs = 5000) {
  let current: RegistrySelection | undefined = initial;
  const order: string[] = [];
  const getSelection = vi.fn(
    async (_tenantId: string, _reference: RegistryModelReference, _signal?: AbortSignal) => {
      order.push('load');
      return structuredClone(current);
    },
  );
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected admin operation');
  };
  const store: ModelRegistryStore = {
    getSelection,
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
    recordHealth: unused,
    recordProbe: unused,
    listProbes: unused,
  };
  const respond = vi.fn(() => ({
    outcome: 'success' as const,
    text: '{"findings":[]}',
    usage: { inputTokens: 8, outputTokens: 5 },
  }));
  const adapter = new MockProviderAdapter({ respond });
  const invoke = vi.spyOn(adapter, 'invoke');
  const resolveCredential = vi.fn(async (_reference: string, _signal: AbortSignal) => {
    order.push('resolve');
    return SECRET;
  });
  const createAdapter = vi.fn(async () => {
    order.push('factory');
    return adapter as ProviderAdapter;
  });
  const binding: ApprovedRegistryProvider = {
    providerId: 'mock',
    endpointOrigin: 'mock://local',
    requiresCredential: true,
    createAdapter,
  };
  const runtime = new RegistryRuntime({
    store,
    providers: [binding],
    resolveCredential,
    timeoutMs,
  });
  return {
    runtime,
    store,
    order,
    getSelection,
    adapter,
    invoke,
    respond,
    resolveCredential,
    createAdapter,
    binding,
    setSelection: (next: RegistrySelection | undefined) => {
      current = next;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('tenant credential resolution', () => {
  it('passes tenant and pinned connection identity to the trusted lookup without legacy fallback', async () => {
    const h = harness();
    const legacy = vi.fn(async () => SECRET);
    const lookup = vi.fn(async (request) => {
      expect(request).toMatchObject({
        tenantId: TENANT,
        connectionId: CONNECTION,
        connectionVersion: 2,
        reference: 'vault://synthetic/mock',
      });
      return SECRET;
    });
    const runtime = new RegistryRuntime({
      store: h.store,
      providers: [h.binding],
      resolveCredential: legacy,
      resolveTenantCredential: tenantCredentialResolver({ resolveOwnedConnection: lookup }),
    });
    await runtime.invoke(TENANT, REFERENCE, PLAIN);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(legacy).not.toHaveBeenCalled();
    expect(h.createAdapter).toHaveBeenCalledTimes(1);
  });

  it('denies a tenant mismatch for a shared reference before adapter creation', async () => {
    const h = harness();
    const runtime = new RegistryRuntime({
      store: h.store,
      providers: [h.binding],
      resolveCredential: h.resolveCredential,
      resolveTenantCredential: tenantCredentialResolver({
        resolveOwnedConnection: async () => undefined,
      }),
    });
    await expect(runtime.invoke(OTHER_TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
      reason: 'credentials_unavailable',
    });
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('times out a pending tenant lookup without constructing an adapter', async () => {
    vi.useFakeTimers();
    const h = harness(selection(), 100);
    const entered = deferred<void>();
    const runtime = new RegistryRuntime({
      store: h.store,
      providers: [h.binding],
      resolveCredential: h.resolveCredential,
      resolveTenantCredential: () => {
        entered.resolve();
        return new Promise<string>(() => {});
      },
      timeoutMs: 100,
    });
    const result = runtime.invoke(TENANT, REFERENCE, PLAIN);
    const assertion = expect(result).rejects.toMatchObject({ reason: 'timeout' });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it.each(['changed connection version', 'revocation during lookup'] as const)(
    'blocks adapter creation after %s',
    async (change) => {
      const h = harness();
      const runtime = new RegistryRuntime({
        store: h.store,
        providers: [h.binding],
        resolveCredential: h.resolveCredential,
        resolveTenantCredential: async () => {
          const next = selection();
          if (change === 'changed connection version') {
            h.setSelection({
              ...next,
              connection: { ...next.connection, version: 3 },
              model: { ...next.model, connectionVersion: 3 },
            });
          } else {
            h.setSelection({ ...next, connection: { ...next.connection, revoked: true } });
          }
          return SECRET;
        },
      });
      await expect(runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toBeInstanceOf(
        RegistryRuntimeError,
      );
      expect(h.createAdapter).not.toHaveBeenCalled();
      expect(h.invoke).not.toHaveBeenCalled();
    },
  );

  it('sanitizes adapter creation failures after tenant lookup', async () => {
    const h = harness();
    h.createAdapter.mockRejectedValueOnce(new Error(SECRET));
    const runtime = new RegistryRuntime({
      store: h.store,
      providers: [h.binding],
      resolveCredential: h.resolveCredential,
      resolveTenantCredential: async () => SECRET,
    });
    const result = await runtime.invoke(TENANT, REFERENCE, PLAIN).catch((error: unknown) => error);
    expect(String(result)).not.toContain(SECRET);
    expect(result).toMatchObject({ reason: 'invocation_failed' });
  });
});

describe('registry-backed invocation admission', () => {
  it('routes a connection disable through the operator and denies later invocations', async () => {
    const h = harness();
    await h.runtime.invoke(TENANT, REFERENCE, PLAIN);
    expect(h.invoke).toHaveBeenCalledTimes(1);
    const disable = vi
      .spyOn(h.store, 'setConnectionEnabled')
      .mockImplementation(async (tenant, state) => {
        expect(tenant).toBe(TENANT);
        expect(state).toEqual({ id: CONNECTION, version: 2, enabled: false });
        const current = selection();
        h.setSelection({ ...current, connection: { ...current.connection, enabled: false } });
      });
    await expect(
      runRegistryOperator(h.store, 'enable-connection', TENANT, {
        id: CONNECTION,
        version: 2,
        enabled: false,
      }),
    ).resolves.toEqual({ updated: true });
    expect(disable).toHaveBeenCalledTimes(1);
    h.resolveCredential.mockClear();
    h.createAdapter.mockClear();
    await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
      reason: 'disabled',
    });
    expect(h.resolveCredential).not.toHaveBeenCalled();
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });

  it('does not report a successful disable when the store rejects it', async () => {
    const h = harness();
    vi.spyOn(h.store, 'setConnectionEnabled').mockRejectedValue(new Error('store unavailable'));
    await expect(
      runRegistryOperator(h.store, 'enable-connection', TENANT, {
        id: CONNECTION,
        version: 2,
        enabled: false,
      }),
    ).rejects.toThrow('store unavailable');
    await h.runtime.invoke(TENANT, REFERENCE, PLAIN);
    expect(h.invoke).toHaveBeenCalledTimes(1);
  });
  it.each([null, Number.NaN, Number.POSITIVE_INFINITY, 99, 30_001, 100.5])(
    'rejects malformed or unbounded constructor deadline %s',
    (timeoutMs) => {
      expect(() => harness(selection(), timeoutMs as unknown as number)).toThrow(
        new RegistryRuntimeError('invalid_request'),
      );
    },
  );

  it('loads the exact trusted reference, resolves its vault reference, and invokes the actual adapter with the registered alias', async () => {
    const h = harness();
    const result = await h.runtime.invoke(TENANT, REFERENCE, PLAIN);
    expect(h.getSelection).toHaveBeenCalledTimes(3);
    expect(h.getSelection).toHaveBeenNthCalledWith(1, TENANT, REFERENCE, expect.any(AbortSignal));
    expect(h.getSelection).toHaveBeenNthCalledWith(2, TENANT, REFERENCE, expect.any(AbortSignal));
    expect(h.resolveCredential).toHaveBeenCalledWith(
      'vault://synthetic/mock',
      expect.any(AbortSignal),
    );
    expect(h.createAdapter).toHaveBeenCalledWith(
      selection().connection,
      SECRET,
      expect.any(AbortSignal),
      expect.objectContaining({
        tenantId: TENANT,
        reference: REFERENCE,
        authorize: expect.any(Function),
      }),
    );
    expect(h.order).toEqual(['load', 'load', 'resolve', 'factory', 'load']);
    expect(h.respond).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'registered-review-model',
        maxOutputTokens: 64,
        messages: PLAIN.messages,
      }),
      { signal: expect.any(AbortSignal) },
    );
    expect(result).toEqual({
      provider: 'mock',
      model: 'registered-review-model',
      text: '{"findings":[]}',
      output: undefined,
      finishReason: 'stop',
      usage: { inputTokens: 8, outputTokens: 5 },
    });
  });

  it('uses the existing mock adapter and shared structured-output parser, rather than accepting an output marker', async () => {
    const h = harness();
    const input: RegistryInvocation<ReviewFindingSpecs> = {
      ...PLAIN,
      structuredOutput: { name: 'review_findings', schema: ReviewFindingsSchema },
    };
    const result = await h.runtime.invoke(TENANT, REFERENCE, input);
    expect(h.respond).toHaveBeenCalledTimes(1);
    expect(result.output).toEqual({ findings: [] });
  });

  it('sends the admitted structured-output snapshot after the caller mutates its declaration during credential resolution', async () => {
    const h = harness();
    const entered = deferred<void>();
    const credential = deferred<string>();
    const observed: { name: string | undefined; acceptsOriginalShape: boolean }[] = [];
    const adapter = new MockProviderAdapter({
      respond: (request) => {
        observed.push({
          name: request.structuredOutput?.name,
          acceptsOriginalShape:
            request.structuredOutput?.schema.safeParse({ findings: [] }).success ?? false,
        });
        return {
          outcome: 'success',
          text: request.structuredOutput?.name === 'admitted_findings' ? '{"findings":[]}' : '[]',
          usage: { inputTokens: 8, outputTokens: 5 },
        };
      },
    });
    h.createAdapter.mockResolvedValueOnce(adapter);
    h.resolveCredential.mockImplementationOnce(async () => {
      entered.resolve();
      return credential.promise;
    });
    const declaration = { name: 'admitted_findings', schema: ReviewFindingsSchema };
    const input: RegistryInvocation<ReviewFindingSpecs> = {
      ...PLAIN,
      structuredOutput: declaration,
    };
    const pending = h.runtime.invoke(TENANT, REFERENCE, input).then(
      (value) => ({ value, error: undefined }),
      (error: unknown) => ({ value: undefined, error }),
    );
    await entered.promise;
    declaration.name = 'mutated_findings';
    Reflect.set(declaration, 'schema', ReviewFindingsSchema.shape.findings);
    credential.resolve(SECRET);
    const result = await pending;
    expect(h.createAdapter).toHaveBeenCalledTimes(1);
    expect(observed).toEqual([{ name: 'admitted_findings', acceptsOriginalShape: true }]);
    expect(result.error).toBeUndefined();
    expect(result.value?.output).toEqual({ findings: [] });
  });

  it('reads a caller structured-output getter once and uses that owned declaration throughout invocation', async () => {
    const h = harness();
    let reads = 0;
    const observed: (string | undefined)[] = [];
    const adapter = new MockProviderAdapter({
      respond: (request) => {
        observed.push(request.structuredOutput?.name);
        return {
          outcome: 'success',
          text: request.structuredOutput?.name === 'admitted_findings' ? '{"findings":[]}' : '[]',
          usage: { inputTokens: 8, outputTokens: 5 },
        };
      },
    });
    h.createAdapter.mockResolvedValueOnce(adapter);
    const input: RegistryInvocation<ReviewFindingSpecs> = { ...PLAIN };
    Object.defineProperty(input, 'structuredOutput', {
      get: () => {
        reads += 1;
        return reads === 1
          ? { name: 'admitted_findings', schema: ReviewFindingsSchema }
          : { name: 'mutated_findings', schema: ReviewFindingsSchema.shape.findings };
      },
    });
    const result = await h.runtime.invoke(TENANT, REFERENCE, input);
    expect(reads).toBe(1);
    expect(observed).toEqual(['admitted_findings']);
    expect(result.output).toEqual({ findings: [] });
  });

  it('never resolves credentials for an explicitly credentialless approved adapter', async () => {
    const h = harness();
    const runtime = new RegistryRuntime({
      store: h.store,
      providers: [{ ...h.binding, requiresCredential: false }],
      resolveCredential: h.resolveCredential,
    });
    await runtime.invoke(TENANT, REFERENCE, PLAIN);
    expect(h.resolveCredential).not.toHaveBeenCalled();
    expect(h.createAdapter).toHaveBeenCalledWith(
      selection().connection,
      undefined,
      expect.any(AbortSignal),
      expect.objectContaining({
        tenantId: TENANT,
        reference: REFERENCE,
        authorize: expect.any(Function),
      }),
    );
    expect(h.respond).toHaveBeenCalledTimes(1);
  });

  const rejectedSelections: [
    string,
    (s: RegistrySelection) => RegistrySelection | undefined,
    string,
  ][] = [
    ['missing version', () => undefined, 'unavailable'],
    [
      'disabled connection',
      (s) => ({ ...s, connection: { ...s.connection, enabled: false } }),
      'disabled',
    ],
    ['disabled model', (s) => ({ ...s, model: { ...s.model, enabled: false } }), 'disabled'],
    [
      'revoked connection',
      (s) => ({ ...s, connection: { ...s.connection, revoked: true } }),
      'revoked',
    ],
    [
      'unknown health',
      (s) => ({
        ...s,
        model: { ...s.model, health: { status: 'unknown', checkedAt: null, validUntil: null } },
      }),
      'unhealthy',
    ],
    [
      'unhealthy model',
      (s) => ({ ...s, model: { ...s.model, health: { ...s.model.health, status: 'unhealthy' } } }),
      'unhealthy',
    ],
    [
      'expired health',
      (s) => ({
        ...s,
        model: {
          ...s.model,
          health: { ...s.model.health, validUntil: new Date(Date.now() - 1).toISOString() },
        },
      }),
      'unhealthy',
    ],
    [
      'health beyond five-minute validity',
      (s) => ({
        ...s,
        model: {
          ...s.model,
          health: { ...s.model.health, validUntil: new Date(Date.now() + 300_001).toISOString() },
        },
      }),
      'unhealthy',
    ],
    [
      'future health observation',
      (s) => ({
        ...s,
        model: {
          ...s.model,
          health: { ...s.model.health, checkedAt: new Date(Date.now() + 10_000).toISOString() },
        },
      }),
      'unhealthy',
    ],
    [
      'forged independent-provider fingerprint',
      (s) => ({ ...s, connection: { ...s.connection, providerFingerprint: 'sha256:forged' } }),
      'identity_mismatch',
    ],
    [
      'different endpoint',
      (s) => ({
        ...s,
        connection: { ...s.connection, endpointOrigin: 'https://unapproved.invalid' },
      }),
      'identity_mismatch',
    ],
    [
      'provider with no approved adapter',
      (s) => ({ ...s, connection: { ...s.connection, providerId: 'openai' } }),
      'unsupported',
    ],
  ];

  it.each(rejectedSelections)(
    'rejects %s before credential or adapter work',
    async (_name, change, reason) => {
      const h = harness();
      h.setSelection(change(selection()));
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({ reason });
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.createAdapter).not.toHaveBeenCalled();
      expect(h.invoke).not.toHaveBeenCalled();
    },
  );

  it.each(['id', 'version'] as const)(
    'rejects a returned model with the wrong exact %s before resolving credentials',
    async (field) => {
      const s = selection();
      const changed = field === 'id' ? { ...s.model, id: CONNECTION } : { ...s.model, version: 4 };
      const h = harness({ ...s, model: changed });
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toBeInstanceOf(
        RegistryRuntimeError,
      );
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.invoke).not.toHaveBeenCalled();
    },
  );

  it('rejects a model bound to a different connection revision before resolving credentials', async () => {
    const s = selection();
    const h = harness({ ...s, model: { ...s.model, connectionVersion: 1 } });
    await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toBeInstanceOf(
      RegistryRuntimeError,
    );
    expect(h.resolveCredential).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  const rejectedRequests: [string, RegistryInvocation][] = [
    ['different prompt contract', { ...PLAIN, promptCompatibility: 'ctr-review/v1' }],
    ['missing messages', { ...PLAIN, messages: [] }],
    [
      'too many messages',
      {
        ...PLAIN,
        messages: Array.from({ length: 129 }, () => ({ role: 'user' as const, content: 'x' })),
      },
    ],
    [
      'oversized Unicode prompt',
      { ...PLAIN, messages: [{ role: 'user', content: 'é'.repeat(500_001) }] },
    ],
    ['unapproved output budget', { ...PLAIN, maxOutputTokens: 65 }],
    ['invalid output budget', { ...PLAIN, maxOutputTokens: 0 }],
    ['null output budget', { ...PLAIN, maxOutputTokens: null } as unknown as RegistryInvocation],
    ['fractional output budget', { ...PLAIN, maxOutputTokens: 1.5 }],
    ['invalid role', { ...PLAIN, messages: [{ role: 'invalid' as 'user', content: 'x' }] }],
  ];

  it.each(rejectedRequests)(
    'rejects %s before credential or adapter work',
    async (_name, request) => {
      const h = harness();
      await expect(h.runtime.invoke(TENANT, REFERENCE, request)).rejects.toMatchObject({
        reason: 'invalid_request',
      });
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.createAdapter).not.toHaveBeenCalled();
      expect(h.invoke).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['ASCII', ['x'.repeat(1_000_001)]],
    ['UTF-8', ['é'.repeat(500_001)]],
    ['aggregate', ['x'.repeat(500_000), 'y'.repeat(500_001)]],
  ])(
    'rejects oversized %s messages before allocating their JSON representation',
    async (_name, contents) => {
      const h = harness();
      const stringify = vi.spyOn(JSON, 'stringify');
      await expect(
        h.runtime.invoke(TENANT, REFERENCE, {
          ...PLAIN,
          messages: contents.map((content) => ({ role: 'user', content })),
        }),
      ).rejects.toMatchObject({ reason: 'invalid_request' });
      expect(
        stringify.mock.calls.some(
          ([value]) =>
            Array.isArray(value) &&
            value.some(
              (message: unknown) =>
                message !== null &&
                typeof message === 'object' &&
                'content' in message &&
                contents.includes(message.content as string),
            ),
        ),
      ).toBe(false);
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.createAdapter).not.toHaveBeenCalled();
    },
  );

  it('rejects a nonprimitive message role without invoking its JSON serializer', async () => {
    const h = harness();
    const serializeRole = vi.fn(() => 'user');
    await expect(
      h.runtime.invoke(TENANT, REFERENCE, {
        ...PLAIN,
        messages: [{ role: { toJSON: serializeRole } as unknown as 'user', content: 'synthetic' }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid_request' });
    expect(serializeRole).not.toHaveBeenCalled();
    expect(h.resolveCredential).not.toHaveBeenCalled();
  });

  it('snapshots the message array and primitive fields exactly once before serialization', async () => {
    const h = harness();
    const role = vi.fn(() => 'user' as const);
    const content = vi.fn(() => 'Synthetic review request');
    const messages = vi.fn(() => [
      {
        get role() {
          return role();
        },
        get content() {
          return content();
        },
      },
    ]);
    await expect(
      h.runtime.invoke(TENANT, REFERENCE, {
        promptCompatibility: 'plain-text/v1',
        get messages() {
          return messages();
        },
      }),
    ).resolves.toMatchObject({ model: 'registered-review-model' });
    expect(messages).toHaveBeenCalledTimes(1);
    expect(role).toHaveBeenCalledTimes(1);
    expect(content).toHaveBeenCalledTimes(1);
  });

  it.each(['"', '\\', '\u0001'])(
    'retains the exact JSON byte cap for escaping expansion of %j',
    async (character) => {
      const h = harness();
      await expect(
        h.runtime.invoke(TENANT, REFERENCE, {
          ...PLAIN,
          messages: [{ role: 'user', content: character.repeat(500_001) }],
        }),
      ).rejects.toMatchObject({ reason: 'invalid_request' });
      expect(h.resolveCredential).not.toHaveBeenCalled();
    },
  );

  it('accepts an exact one-million-byte serialized message array', async () => {
    const h = harness();
    const overhead = Buffer.byteLength(JSON.stringify([{ role: 'user', content: '' }]));
    await expect(
      h.runtime.invoke(TENANT, REFERENCE, {
        ...PLAIN,
        messages: [{ role: 'user', content: 'x'.repeat(1_000_000 - overhead) }],
      }),
    ).resolves.toMatchObject({ model: 'registered-review-model' });
  });

  it('rejects a structured request not approved in the persisted capability profile before resolution', async () => {
    const s = selection();
    const h = harness({
      ...s,
      model: { ...s.model, capabilities: { ...s.model.capabilities, structuredOutput: false } },
    });
    await expect(
      h.runtime.invoke(TENANT, REFERENCE, {
        ...PLAIN,
        structuredOutput: { name: 'findings', schema: ReviewFindingsSchema },
      }),
    ).rejects.toMatchObject({ reason: 'invalid_request' });
    expect(h.resolveCredential).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it.each(['revoked', 'disabled', 'definition'] as const)(
    'rechecks %s after initial admission and before credential resolution',
    async (state) => {
      const h = harness();
      const first = selection();
      h.getSelection.mockImplementationOnce(async () => {
        h.setSelection({
          ...first,
          connection: {
            ...first.connection,
            revoked: state === 'revoked',
            enabled: state !== 'disabled',
          },
          model: {
            ...first.model,
            modelAlias: state === 'definition' ? 'changed' : first.model.modelAlias,
          },
        });
        return first;
      });
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
        reason: state === 'definition' ? 'unavailable' : state,
      });
      expect(h.getSelection).toHaveBeenCalledTimes(2);
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.createAdapter).not.toHaveBeenCalled();
    },
  );

  it.each(['revoked', 'disabled', 'missing'] as const)(
    'rechecks %s state after asynchronous credential resolution',
    async (state) => {
      const h = harness();
      h.resolveCredential.mockImplementationOnce(async () => {
        const s = selection();
        h.setSelection(
          state === 'missing'
            ? undefined
            : {
                ...s,
                connection: {
                  ...s.connection,
                  revoked: state === 'revoked',
                  enabled: state !== 'disabled',
                },
              },
        );
        return SECRET;
      });
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
        reason: state === 'missing' ? 'unavailable' : state,
      });
      expect(h.getSelection).toHaveBeenCalledTimes(3);
      expect(h.invoke).not.toHaveBeenCalled();
    },
  );

  it('rechecks immutable definition identity after adapter construction', async () => {
    const h = harness();
    h.createAdapter.mockImplementationOnce(async () => {
      const s = selection();
      h.setSelection({ ...s, model: { ...s.model, modelAlias: 'changed-alias' } });
      return h.adapter;
    });
    await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(h.invoke).not.toHaveBeenCalled();
  });
});

describe('registry invocation bounded failures', () => {
  it('redacts thrown database and resolver errors and never calls the adapter', async () => {
    const database = harness();
    database.getSelection.mockRejectedValueOnce(new Error(`postgres://user:${SECRET}@host/db`));
    const dbError = await database.runtime
      .invoke(TENANT, REFERENCE, PLAIN)
      .catch((error: unknown) => error);
    expect(dbError).toMatchObject({ reason: 'unavailable' });
    expect(String(dbError)).not.toContain(SECRET);
    expect(database.resolveCredential).not.toHaveBeenCalled();
    const vault = harness();
    vault.resolveCredential.mockRejectedValueOnce(new Error(SECRET));
    const vaultError = await vault.runtime
      .invoke(TENANT, REFERENCE, PLAIN)
      .catch((error: unknown) => error);
    expect(vaultError).toMatchObject({ reason: 'credentials_unavailable' });
    expect(String(vaultError)).not.toContain(SECRET);
    expect(vault.createAdapter).not.toHaveBeenCalled();
  });

  it.each(['', 'x'.repeat(16_385)])(
    'rejects an unusable resolved credential without exposing it',
    async (credential) => {
      const h = harness();
      h.resolveCredential.mockResolvedValueOnce(credential);
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
        reason: 'credentials_unavailable',
      });
      expect(h.createAdapter).not.toHaveBeenCalled();
    },
  );

  it('redacts factory and actual mock responder failures', async () => {
    const factory = harness();
    factory.createAdapter.mockRejectedValueOnce(new Error(SECRET));
    const first = await factory.runtime
      .invoke(TENANT, REFERENCE, PLAIN)
      .catch((error: unknown) => error);
    expect(first).toMatchObject({ reason: 'invocation_failed' });
    expect(String(first)).not.toContain(SECRET);
    const responder = harness();
    responder.respond.mockImplementationOnce(() => {
      throw new Error(SECRET);
    });
    const second = await responder.runtime
      .invoke(TENANT, REFERENCE, PLAIN)
      .catch((error: unknown) => error);
    expect(second).toMatchObject({ reason: 'invocation_failed' });
    expect(String(second)).not.toContain(SECRET);
  });

  it.each<readonly [ProviderErrorKind, number, boolean]>([
    ['timeout', 408, true],
    ['quota_exhausted', 402, false],
    ['rate_limited', 429, true],
    ['authentication', 401, false],
  ])(
    'retains safe %s provider failure semantics without raw diagnostics',
    async (kind, statusCode, retryable) => {
      const h = harness();
      const failure = new ProviderError({ provider: 'mock', kind, statusCode });
      Object.assign(failure, { message: SECRET, cause: { secret: SECRET }, retryable: !retryable });
      h.invoke.mockRejectedValueOnce(failure);
      const result: unknown = await h.runtime
        .invoke(TENANT, REFERENCE, PLAIN)
        .catch((error: unknown) => error);
      expect(result).toMatchObject({
        reason: 'invocation_failed',
        providerFailure: { kind, statusCode, retryable },
      });
      expect(String(result)).not.toContain(SECRET);
      expect(JSON.stringify(result)).not.toContain(SECRET);
      expect(Object.keys((result as RegistryRuntimeError).providerFailure!)).toEqual([
        'kind',
        'retryable',
        'statusCode',
      ]);
      expect(Object.isFrozen((result as RegistryRuntimeError).providerFailure)).toBe(true);
    },
  );

  it('discards hostile provider classification properties rather than exposing raw errors', async () => {
    const h = harness();
    h.invoke.mockRejectedValueOnce(
      new Proxy(
        {},
        {
          get: () => {
            throw new Error(SECRET);
          },
        },
      ),
    );
    const result: unknown = await h.runtime
      .invoke(TENANT, REFERENCE, PLAIN)
      .catch((error: unknown) => error);
    expect(result).toMatchObject({
      reason: 'invocation_failed',
      providerFailure: { kind: 'unknown', retryable: false, statusCode: undefined },
    });
    expect(String(result)).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it.each(['provider', 'capabilities'] as const)(
    'rejects a factory adapter with mismatched %s without invocation',
    async (mismatch) => {
      const h = harness();
      const adapter = new MockProviderAdapter({
        provider: mismatch === 'provider' ? 'unapproved' : 'mock',
        capabilities: { streaming: false, structuredOutput: false },
        respond: h.respond,
      });
      const called = vi.spyOn(adapter, 'invoke');
      h.createAdapter.mockResolvedValueOnce(adapter);
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
        reason: 'identity_mismatch',
      });
      expect(called).not.toHaveBeenCalled();
    },
  );

  it('does no registry or secret work for an already aborted call', async () => {
    const h = harness();
    const controller = new AbortController();
    controller.abort();
    await expect(
      h.runtime.invoke(TENANT, REFERENCE, PLAIN, controller.signal),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(h.getSelection).not.toHaveBeenCalled();
    expect(h.resolveCredential).not.toHaveBeenCalled();
  });

  it('cancels pending credential resolution without constructing or invoking an adapter', async () => {
    const h = harness();
    const controller = new AbortController();
    const entered = deferred<void>();
    const credential = deferred<string>();
    h.resolveCredential.mockImplementationOnce(async () => {
      entered.resolve();
      return credential.promise;
    });
    const result = h.runtime.invoke(TENANT, REFERENCE, PLAIN, controller.signal);
    await entered.promise;
    controller.abort();
    await expect(result).rejects.toMatchObject({ reason: 'cancelled' });
    credential.resolve(SECRET);
    await Promise.resolve();
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('returns timeout and aborts a non-cooperating credential resolver at the overall deadline', async () => {
    vi.useFakeTimers();
    const h = harness(selection(), 100);
    const entered = deferred<void>();
    let signal: AbortSignal | undefined;
    h.resolveCredential.mockImplementationOnce(async (_reference, received) => {
      signal = received;
      entered.resolve();
      return new Promise<string>(() => {});
    });
    const result = h.runtime.invoke(TENANT, REFERENCE, PLAIN);
    const assertion = expect(result).rejects.toMatchObject({ reason: 'timeout' });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(signal?.aborted).toBe(true);
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('does not report completion if an adapter ignores cancellation and later returns a success', async () => {
    const h = harness();
    const entered = deferred<void>();
    const late = deferred<ProviderResponse>();
    let signal: AbortSignal | undefined;
    h.invoke.mockImplementationOnce(async (_request, options) => {
      signal = options?.signal;
      entered.resolve();
      return late.promise;
    });
    const controller = new AbortController();
    const result = h.runtime.invoke(TENANT, REFERENCE, PLAIN, controller.signal);
    await entered.promise;
    controller.abort();
    await expect(result).rejects.toMatchObject({ reason: 'cancelled' });
    late.resolve({
      provider: 'mock',
      model: 'registered-review-model',
      text: 'late',
      output: undefined,
      finishReason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    await Promise.resolve();
    expect(signal?.aborted).toBe(true);
  });

  it('rejects malformed structured text even when an adapter supplies a fabricated parsed-output field', async () => {
    const h = harness();
    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'registered-review-model',
      text: 'not-json',
      output: { findings: [] },
      finishReason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
    } as unknown as ProviderResponse<never>);
    await expect(
      h.runtime.invoke(TENANT, REFERENCE, {
        ...PLAIN,
        structuredOutput: { name: 'findings', schema: ReviewFindingsSchema },
      }),
    ).rejects.toMatchObject({ reason: 'output_invalid' });
  });

  it('returns the same adapter response values that were validated', async () => {
    const h = harness();
    let reads = 0;
    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'registered-review-model',
      get text() {
        reads += 1;
        return reads <= 3 ? '{"findings":[]}' : 'unvalidated';
      },
      output: undefined,
      finishReason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const result = await h.runtime.invoke(TENANT, REFERENCE, {
      ...PLAIN,
      structuredOutput: { name: 'findings', schema: ReviewFindingsSchema },
    });
    expect(reads).toBe(1);
    expect(result.text).toBe('{"findings":[]}');
    expect(result.output).toEqual({ findings: [] });
  });

  it('rejects an adapter response whose fields cannot be read', async () => {
    const h = harness();
    h.invoke.mockResolvedValueOnce({
      get provider(): string {
        throw new Error('private adapter detail');
      },
      model: 'registered-review-model',
      text: '{}',
      output: undefined,
      finishReason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
      reason: 'output_invalid',
    });
  });

  it('rejects adapter usage with extra fields', async () => {
    const h = harness();
    const usage = { inputTokens: 1, outputTokens: 1, cachedInputTokens: 1 };
    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'registered-review-model',
      text: 'synthetic',
      output: undefined,
      finishReason: 'stop',
      usage,
    });
    await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
      reason: 'output_invalid',
    });
  });

  it.each([
    'wrong-provider',
    'wrong-model',
    'negative-usage',
    'over-budget',
    'oversized-text',
  ] as const)('rejects %s output from a faulty adapter', async (kind) => {
    const h = harness();
    h.invoke.mockResolvedValueOnce({
      provider: kind === 'wrong-provider' ? 'other' : 'mock',
      model: kind === 'wrong-model' ? 'other' : 'registered-review-model',
      text: kind === 'oversized-text' ? 'é'.repeat(1_000_001) : 'synthetic',
      output: undefined,
      finishReason: 'stop',
      usage: {
        inputTokens: kind === 'negative-usage' ? -1 : 1,
        outputTokens: kind === 'over-budget' ? 65 : 1,
      },
    });
    await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
      reason: 'output_invalid',
    });
  });

  it('returns only the provider response contract, dropping untrusted extra fields', async () => {
    const h = harness();
    h.invoke.mockResolvedValueOnce({
      provider: 'mock',
      model: 'registered-review-model',
      text: 'synthetic',
      output: undefined,
      finishReason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
      credential: SECRET,
    } as ProviderResponse);
    const result = await h.runtime.invoke(TENANT, REFERENCE, PLAIN);
    expect(result).not.toHaveProperty('credential');
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });
});

// These are synthetic owner-review records and adapter request gates. They provide
// no approval of any vendor's real terms and do not make a live provider request.
const SYNTHETIC_CONTRACT = {
  version: 'synthetic-managed-test/v1',
  sha256: `sha256:${'a'.repeat(64)}`,
} as const;

function managedSelection(): RegistrySelection {
  const s = selection();
  const fingerprint = `sha256:${createHash('sha256').update('ctr-independent-provider/v1:openai').digest('hex')}`;
  return {
    ...s,
    connection: {
      ...s.connection,
      providerId: 'openai',
      endpointOrigin: 'https://api.openai.com',
      providerFingerprint: fingerprint,
    },
    activationReview: {
      id: '40000000-0000-4000-8000-000000000001',
      tenantId: TENANT,
      connectionId: CONNECTION,
      connectionVersion: 2,
      providerFingerprint: fingerprint,
      contractVersion: SYNTHETIC_CONTRACT.version,
      contractSha256: SYNTHETIC_CONTRACT.sha256,
      documentUrl: 'https://terms.invalid/synthetic-only',
      reviewedBy: 'synthetic-test-owner',
      reviewedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      decision: 'approved',
      revokedAt: null,
    },
  };
}

function managedHarness(
  initial = managedSelection(),
  options: {
    contract?: ApprovedRegistryProvider['activationContract'] | null;
    modelProfile?: ApprovedRegistryProvider['modelProfile'] | null;
    requiresCredential?: boolean;
    requests?: number;
  } = {},
) {
  const h = harness(initial);
  const transport = vi.fn();
  let context: RegistryProviderCallContext;
  let beforeAuthorize: () => void | Promise<void> = () => {};
  const delegated = new MockProviderAdapter({ provider: 'openai', respond: h.respond });
  const adapter: ProviderAdapter = {
    provider: 'openai',
    capabilities: delegated.capabilities,
    async invoke<T = never>(
      request: ProviderRequest<T>,
      callOptions?: ProviderCallOptions,
    ): Promise<ProviderResponse<T>> {
      for (let index = 0; index < (options.requests ?? 1); index += 1) {
        await beforeAuthorize();
        await context.authorize(callOptions?.signal ?? new AbortController().signal);
        transport();
      }
      return delegated.invoke(request, callOptions);
    },
    stream: delegated.stream.bind(delegated),
  };
  const invoke = vi.spyOn(adapter, 'invoke');
  const createAdapter = vi.fn(
    async (
      _connection: RegistryConnectionRecord,
      _credential: string | undefined,
      _signal: AbortSignal,
      received: RegistryProviderCallContext,
    ) => {
      context = received;
      return adapter;
    },
  );
  const contract = options.contract === undefined ? SYNTHETIC_CONTRACT : options.contract;
  // This exact-alias fixture policy is not a production model qualification.
  const modelProfile =
    options.modelProfile === undefined
      ? (alias: string) =>
          alias === initial.model.modelAlias
            ? Object.freeze({ profile: 'synthetic-fixture-model/v1', modelId: alias })
            : undefined
      : options.modelProfile;
  const binding: ApprovedRegistryProvider = {
    providerId: 'openai',
    endpointOrigin: 'https://api.openai.com',
    requiresCredential: options.requiresCredential ?? true,
    ...(contract === null ? {} : { activationContract: contract }),
    ...(modelProfile === null ? {} : { modelProfile }),
    createAdapter,
  };
  const runtime = new RegistryRuntime({
    store: h.store,
    providers: [binding],
    resolveCredential: h.resolveCredential,
  });
  return {
    ...h,
    runtime,
    createAdapter,
    adapter,
    invoke,
    transport,
    setBeforeAuthorize: (hook: () => void | Promise<void>) => {
      beforeAuthorize = hook;
    },
  };
}

describe('persisted managed-provider activation review', () => {
  it('rejects a review revoked after admission before resolving credentials', async () => {
    const first = managedSelection();
    const h = managedHarness(first);
    h.getSelection.mockImplementationOnce(async () => {
      h.setSelection({
        ...first,
        activationReview: { ...first.activationReview!, revokedAt: new Date().toISOString() },
      });
      return first;
    });
    await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
      reason: 'terms_not_current',
    });
    expect(h.getSelection).toHaveBeenCalledTimes(2);
    expect(h.resolveCredential).not.toHaveBeenCalled();
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.transport).not.toHaveBeenCalled();
  });

  it.each([
    ['unqualified-latest', 'unsupported'],
    ['claude-sonnet-4-6', 'credentials_unavailable'],
  ])(
    'applies the actual source model policy before mounted-key resolution for %s',
    async (modelAlias, reason) => {
      const s = managedSelection();
      const providerFingerprint = `sha256:${createHash('sha256').update('ctr-independent-provider/v1:anthropic').digest('hex')}`;
      const h = harness({
        ...s,
        connection: {
          ...s.connection,
          providerId: 'anthropic',
          endpointOrigin: 'https://api.anthropic.com',
          providerFingerprint,
        },
        model: { ...s.model, modelAlias },
        activationReview: { ...s.activationReview!, providerFingerprint },
      });
      const runtime = createAnthropicRegistryRuntime(h.store, {
        contractVersion: SYNTHETIC_CONTRACT.version,
        contractSha256: SYNTHETIC_CONTRACT.sha256,
        credentialReference: s.connection.vaultReference!,
        // /proc cannot contain this regular key file. Reaching the resolver must fail,
        // while an unsupported model must be rejected before trying to open it.
        credentialFile: '/proc/ctr-registry-synthetic-missing-key',
      });
      await expect(runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({ reason });
      expect(h.getSelection).toHaveBeenCalledTimes(reason === 'credentials_unavailable' ? 2 : 1);
    },
  );

  const invalidProfiles: [string, ApprovedRegistryProvider['modelProfile'] | null][] = [
    ['missing source policy', null],
    ['unqualified alias', () => undefined],
    [
      'different model identity',
      () => ({ profile: 'synthetic-fixture-model/v1', modelId: 'not-the-selected-model' }),
    ],
    ['empty profile identity', (alias) => ({ profile: '', modelId: alias })],
    ['oversized profile identity', (alias) => ({ profile: 'x'.repeat(129), modelId: alias })],
    [
      'throwing source policy',
      () => {
        throw new Error(SECRET);
      },
    ],
  ];

  it.each(invalidProfiles)(
    'rejects a managed model with %s before credential, factory, or invocation work',
    async (_name, modelProfile) => {
      const h = managedHarness(managedSelection(), { modelProfile });
      const error: unknown = await h.runtime
        .invoke(TENANT, REFERENCE, PLAIN)
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ reason: 'unsupported' });
      expect(String(error)).not.toContain(SECRET);
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.createAdapter).not.toHaveBeenCalled();
      expect(h.invoke).not.toHaveBeenCalled();
      expect(h.transport).not.toHaveBeenCalled();
    },
  );

  it('does not substitute caller or registry qualification flags for a missing trusted model policy', async () => {
    const s = managedSelection();
    const flagged = { ...s, model: { ...s.model, qualified: true, profile: 'claimed-qualified' } };
    const h = managedHarness(flagged, { modelProfile: null });
    const request = { ...PLAIN, qualified: true, profile: 'claimed-qualified' };
    await expect(h.runtime.invoke(TENANT, REFERENCE, request)).rejects.toMatchObject({
      reason: 'unsupported',
    });
    expect(h.resolveCredential).not.toHaveBeenCalled();
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('admits a matching synthetic owner review and re-authorizes every adapter request', async () => {
    const h = managedHarness(managedSelection(), { requests: 2 });
    const response = await h.runtime.invoke(TENANT, REFERENCE, PLAIN);
    expect(response.provider).toBe('openai');
    expect(h.resolveCredential).toHaveBeenCalledTimes(1);
    expect(h.createAdapter).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: 'openai' }),
      SECRET,
      expect.any(AbortSignal),
      expect.objectContaining({
        tenantId: TENANT,
        reference: REFERENCE,
        authorize: expect.any(Function),
      }),
    );
    expect(h.getSelection).toHaveBeenCalledTimes(5);
    expect(h.transport).toHaveBeenCalledTimes(2);
    expect(h.respond).toHaveBeenCalledTimes(1);
  });

  it('expires its per-call adapter authorization context when the invocation completes', async () => {
    const h = managedHarness();
    await h.runtime.invoke(TENANT, REFERENCE, PLAIN);
    const context = h.createAdapter.mock.calls[0]![3];
    const previousLoads = h.getSelection.mock.calls.length;
    await expect(context.authorize(new AbortController().signal)).rejects.toBeInstanceOf(
      RegistryRuntimeError,
    );
    expect(h.getSelection).toHaveBeenCalledTimes(previousLoads);
    expect(h.transport).toHaveBeenCalledTimes(1);
  });

  const reviewChanges: [
    string,
    (review: RegistryActivationReview) => RegistryActivationReview | null,
  ][] = [
    ['missing review', () => null],
    ['wrong tenant', (r) => ({ ...r, tenantId: '10000000-0000-4000-8000-000000000002' })],
    ['wrong connection', (r) => ({ ...r, connectionId: MODEL })],
    ['wrong connection revision', (r) => ({ ...r, connectionVersion: 1 })],
    [
      'wrong provider fingerprint',
      (r) => ({ ...r, providerFingerprint: `sha256:${'b'.repeat(64)}` }),
    ],
    ['wrong contract hash', (r) => ({ ...r, contractSha256: `sha256:${'b'.repeat(64)}` })],
    ['wrong contract version', (r) => ({ ...r, contractVersion: 'synthetic-managed-test/v0' })],
    ['future review', (r) => ({ ...r, reviewedAt: new Date(Date.now() + 10_000).toISOString() })],
    ['expired review', (r) => ({ ...r, expiresAt: new Date(Date.now() - 1).toISOString() })],
    ['rejected review', (r) => ({ ...r, decision: 'rejected' })],
    ['revoked review', (r) => ({ ...r, revokedAt: new Date().toISOString() })],
    ['invalid review start', (r) => ({ ...r, reviewedAt: 'not-a-date' })],
    ['invalid review end', (r) => ({ ...r, expiresAt: 'not-a-date' })],
    [
      'validity beyond ninety days',
      (r) => ({ ...r, expiresAt: new Date(Date.now() + 91 * 24 * 60 * 60 * 1000).toISOString() }),
    ],
  ];

  it.each(reviewChanges)(
    'rejects %s before resolving credentials or constructing an adapter',
    async (_name, change) => {
      const s = managedSelection();
      const h = managedHarness({ ...s, activationReview: change(s.activationReview!) });
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
        reason: 'terms_not_current',
      });
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.createAdapter).not.toHaveBeenCalled();
      expect(h.invoke).not.toHaveBeenCalled();
      expect(h.transport).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['missing contract', null],
    [
      'unknown contract version',
      { ...SYNTHETIC_CONTRACT, version: 'not-the-reviewed-contract/v1' },
    ],
    ['different contract digest', { ...SYNTHETIC_CONTRACT, sha256: `sha256:${'b'.repeat(64)}` }],
    ['malformed contract digest', { ...SYNTHETIC_CONTRACT, sha256: 'not-a-sha256' }],
    ['malformed contract version', { ...SYNTHETIC_CONTRACT, version: 'unknown contract' }],
  ] as const)(
    'rejects a trusted binding with %s before credential resolution',
    async (_name, contract) => {
      const h = managedHarness(managedSelection(), { contract });
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
        reason: 'terms_not_current',
      });
      expect(h.resolveCredential).not.toHaveBeenCalled();
      expect(h.createAdapter).not.toHaveBeenCalled();
      expect(h.transport).not.toHaveBeenCalled();
    },
  );

  it('rejects a credentialless managed binding despite a matching synthetic review', async () => {
    const h = managedHarness(managedSelection(), { requiresCredential: false });
    await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
      reason: 'terms_not_current',
    });
    expect(h.resolveCredential).not.toHaveBeenCalled();
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it.each(['resolver', 'factory'] as const)(
    'rejects review revocation during the %s before invoking the adapter',
    async (phase) => {
      const s = managedSelection();
      const h = managedHarness(s);
      const revoke = () =>
        h.setSelection({
          ...s,
          activationReview: { ...s.activationReview!, revokedAt: new Date().toISOString() },
        });
      if (phase === 'resolver')
        h.resolveCredential.mockImplementationOnce(async () => {
          revoke();
          return SECRET;
        });
      else
        h.createAdapter.mockImplementationOnce(async () => {
          revoke();
          return h.adapter;
        });
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
        reason: 'terms_not_current',
      });
      expect(h.invoke).not.toHaveBeenCalled();
      expect(h.transport).not.toHaveBeenCalled();
    },
  );

  it.each(['resolver', 'factory'] as const)(
    'rejects a review expiring during the %s before invoking the adapter',
    async (phase) => {
      const s = managedSelection();
      const h = managedHarness(s);
      const expire = () =>
        h.setSelection({
          ...s,
          activationReview: {
            ...s.activationReview!,
            expiresAt: new Date(Date.now() - 1).toISOString(),
          },
        });
      if (phase === 'resolver')
        h.resolveCredential.mockImplementationOnce(async () => {
          expire();
          return SECRET;
        });
      else
        h.createAdapter.mockImplementationOnce(async () => {
          expire();
          return h.adapter;
        });
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
        reason: 'terms_not_current',
      });
      expect(h.invoke).not.toHaveBeenCalled();
      expect(h.transport).not.toHaveBeenCalled();
    },
  );

  it.each(['revoked', 'expired'] as const)(
    'prevents a second adapter request when its review becomes %s after the first request',
    async (state) => {
      const s = managedSelection();
      const h = managedHarness(s, { requests: 2 });
      let requests = 0;
      h.setBeforeAuthorize(() => {
        requests += 1;
        if (requests === 2)
          h.setSelection({
            ...s,
            activationReview: {
              ...s.activationReview!,
              ...(state === 'revoked'
                ? { revokedAt: new Date().toISOString() }
                : { expiresAt: new Date(Date.now() - 1).toISOString() }),
            },
          });
      });
      await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toBeInstanceOf(
        RegistryRuntimeError,
      );
      expect(h.invoke).toHaveBeenCalledTimes(1);
      expect(h.transport).toHaveBeenCalledTimes(1);
      expect(h.respond).not.toHaveBeenCalled();
    },
  );

  it('rejects an adapter identifying as a vendor when its trusted binding is mock, before invocation', async () => {
    const h = harness();
    const syntheticVendor = new MockProviderAdapter({ provider: 'openai', respond: h.respond });
    const invoke = vi.spyOn(syntheticVendor, 'invoke');
    h.createAdapter.mockResolvedValueOnce(syntheticVendor);
    await expect(h.runtime.invoke(TENANT, REFERENCE, PLAIN)).rejects.toMatchObject({
      reason: 'identity_mismatch',
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(h.respond).not.toHaveBeenCalled();
  });
});
