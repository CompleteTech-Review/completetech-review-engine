import { describe, expect, it, vi } from 'vitest';
import {
  CatalogUnavailableError,
  createModelRegistryCatalog,
} from '../src/model-registry-catalog.js';
import type { CatalogPorts } from '../src/model-registry-catalog.js';

function fixture(modelId = 'model-a'): Awaited<ReturnType<CatalogPorts['resolve']>> {
  return {
    principal: { verified: true, tenantId: 'tenant', actorId: 'actor' },
    tenantId: 'tenant',
    actorId: 'actor',
    expiresAt: Date.now() + 10_000,
    permitted: [{ modelId, modelVersion: 1 }],
    metadata: [{ tenantId: 'tenant', modelId, modelVersion: 1, capabilities: ['streaming'] }],
  };
}
function setup(value = fixture()) {
  const ports: CatalogPorts = {
    resolve: vi.fn().mockResolvedValue(value),
    audit: vi.fn().mockResolvedValue({ committed: true }),
  };
  return {
    ports,
    catalog: createModelRegistryCatalog(ports, { timeoutMs: 1000, maxConcurrency: 1 }),
  };
}
describe('unregistered catalog seam with synthetic trusted ports', () => {
  it('sanitizes malformed options and throwing option getters at construction', () => {
    const { ports } = setup();
    const secret = new Error('secret configuration detail', { cause: 'secret cause' });
    const arbitrary = { secret: 'arbitrary thrown value' };
    const timeout = vi.fn((): number => {
      throw secret;
    });
    const concurrency = vi.fn((): number => {
      throw arbitrary;
    });
    const readTimeout = vi.fn(() => 1000);
    const options: Parameters<typeof createModelRegistryCatalog>[1][] = [
      {
        get timeoutMs() {
          return timeout();
        },
        maxConcurrency: 1,
      },
      {
        get timeoutMs() {
          return readTimeout();
        },
        get maxConcurrency() {
          return concurrency();
        },
      },
      null as unknown as Parameters<typeof createModelRegistryCatalog>[1],
      undefined as unknown as Parameters<typeof createModelRegistryCatalog>[1],
    ];
    for (const option of options) {
      let caught: unknown;
      try {
        createModelRegistryCatalog(ports, option);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(CatalogUnavailableError);
      expect(caught).not.toBe(secret);
      expect(caught).not.toBe(arbitrary);
      expect((caught as CatalogUnavailableError).name).toBe('CatalogUnavailableError');
      expect((caught as CatalogUnavailableError).message).toBe('Catalog unavailable');
      expect((caught as CatalogUnavailableError).cause).toBeUndefined();
      expect(JSON.stringify(caught)).not.toContain('secret');
    }
    expect(timeout).toHaveBeenCalledOnce();
    expect(readTimeout).toHaveBeenCalledOnce();
    expect(concurrency).toHaveBeenCalledOnce();
    expect(ports.resolve).not.toHaveBeenCalled();
    expect(ports.audit).not.toHaveBeenCalled();
  });
  it('returns only each caller’s explicitly permitted subset and strips private fields', async () => {
    const first = fixture();
    Object.assign(first.metadata[0]!, {
      endpoint: 'secret-endpoint',
      vaultReference: 'secret-vault',
    });
    const a = setup(first);
    const b = setup(fixture('model-b'));
    expect(await a.catalog.list()).toEqual([
      { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] },
    ]);
    expect(await b.catalog.list()).toEqual([
      { modelId: 'model-b', modelVersion: 1, capabilities: ['streaming'] },
    ]);
    expect(JSON.stringify(vi.mocked(a.ports.audit).mock.calls)).not.toContain('secret');
  });
  it('requires an exact model version and tenant before auditing any catalog result', async () => {
    const permitted = fixture();
    permitted.permitted = [{ modelId: 'model-a', modelVersion: 2 }];
    permitted.metadata = [
      { tenantId: 'tenant', modelId: 'model-a', modelVersion: 2, capabilities: [] },
    ];
    const allowed = setup(permitted);
    await expect(allowed.catalog.list()).resolves.toEqual([
      { modelId: 'model-a', modelVersion: 2, capabilities: [] },
    ]);
    expect(allowed.ports.audit).toHaveBeenCalledOnce();

    const wrongVersion = fixture();
    wrongVersion.metadata[0]!.modelVersion = 2;
    const foreignTenant = fixture();
    foreignTenant.metadata[0]!.tenantId = 'another-tenant';
    const duplicateGrant = fixture();
    duplicateGrant.permitted.push({ ...duplicateGrant.permitted[0]! });
    duplicateGrant.metadata.push({ ...duplicateGrant.metadata[0]! });
    for (const value of [wrongVersion, foreignTenant, duplicateGrant]) {
      const denied = setup(value);
      await expect(denied.catalog.list()).rejects.toThrow(/^Catalog unavailable$/);
      expect(denied.ports.audit).not.toHaveBeenCalled();
    }
  });
  it('fails closed for mismatched identity, cross-tenant or non-subset metadata and malformed bounds', async () => {
    const cases = [fixture(), fixture(), fixture(), fixture(), fixture(), fixture()];
    cases[0]!.principal.verified = false as true;
    cases[1]!.principal.actorId = 'other';
    cases[2]!.metadata[0]!.tenantId = 'other';
    cases[3]!.metadata[0]!.modelId = 'other';
    cases[4]!.metadata[0]!.capabilities = ['private' as 'streaming'];
    cases[5]!.permitted = Array.from({ length: 129 }, (_, i) => ({
      modelId: `m${i}`,
      modelVersion: 1,
    }));
    for (const value of cases)
      await expect(setup(value).catalog.list()).rejects.toThrow('Catalog unavailable');
  });
  it('rejects holes in permitted, metadata, and capabilities before audit', async () => {
    const permitted = fixture();
    permitted.permitted = new Array(1);
    const metadata = fixture();
    metadata.metadata = new Array(1);
    const capabilities = fixture();
    capabilities.metadata[0]!.capabilities = new Array(1);
    for (const value of [permitted, metadata, capabilities]) {
      const { catalog, ports } = setup(value);
      await expect(catalog.list()).rejects.toThrow(/^Catalog unavailable$/);
      expect(ports.audit).not.toHaveBeenCalled();
    }
  });
  it('uses bounded indexed values without invoking caller iterators', async () => {
    const value = fixture();
    const iterator = vi.fn(() => {
      throw new Error('iterator must not be called');
    });
    value.permitted[Symbol.iterator] = iterator;
    value.metadata[Symbol.iterator] = iterator;
    value.metadata[0]!.capabilities[Symbol.iterator] = iterator;
    const { catalog, ports } = setup(value);
    await expect(catalog.list()).resolves.toEqual([
      { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] },
    ]);
    expect(iterator).not.toHaveBeenCalled();
    expect(vi.mocked(ports.audit).mock.calls[0]![0].references).toEqual([
      { modelId: 'model-a', modelVersion: 1 },
    ]);
  });
  it('ignores overlong and stateful iterator yields and rejects invalid indexed values', async () => {
    const value = fixture();
    const overlong = vi.fn(function* (): Generator<
      { modelId: string; modelVersion: number },
      undefined,
      unknown
    > {
      for (let i = 0; i < 129; i++) yield { modelId: `m${i}`, modelVersion: 1 };
      return undefined;
    });
    value.permitted[Symbol.iterator] = overlong;
    const capabilities = value.metadata[0]!.capabilities;
    let calls = 0;
    const changing = vi.fn(function* (): Generator<'streaming', undefined, unknown> {
      calls++;
      yield calls < 3 ? ('streaming' as const) : ('secret' as 'streaming');
      return undefined;
    });
    capabilities[Symbol.iterator] = changing;
    const good = setup(value);
    await expect(good.catalog.list()).resolves.toEqual([
      { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] },
    ]);
    expect(overlong).not.toHaveBeenCalled();
    expect(changing).not.toHaveBeenCalled();

    const empty = fixture();
    empty.permitted = [];
    empty.metadata = [];
    const unending = vi.fn(function* (): Generator<never> {
      while (true) yield* [];
    });
    empty.permitted[Symbol.iterator] = unending;
    empty.metadata[Symbol.iterator] = unending;
    const bounded = setup(empty);
    await expect(bounded.catalog.list()).resolves.toEqual([]);
    expect(unending).not.toHaveBeenCalled();
    expect(bounded.ports.audit).toHaveBeenCalledOnce();

    const bad = fixture();
    bad.metadata[0]!.capabilities[0] = 'secret' as 'streaming';
    bad.metadata[0]!.capabilities[Symbol.iterator] = function* (): Generator<
      'streaming',
      undefined,
      unknown
    > {
      yield 'streaming';
      return undefined;
    };
    const invalid = setup(bad);
    await expect(invalid.catalog.list()).rejects.toThrow(/^Catalog unavailable$/);
    expect(invalid.ports.audit).not.toHaveBeenCalled();
    const badRef = fixture();
    badRef.permitted[0]!.modelVersion = 0;
    badRef.permitted[Symbol.iterator] = function* (): Generator<
      { modelId: string; modelVersion: number },
      undefined,
      unknown
    > {
      yield { modelId: 'model-a', modelVersion: 1 };
      return undefined;
    };
    const invalidRef = setup(badRef);
    await expect(invalidRef.catalog.list()).rejects.toThrow(/^Catalog unavailable$/);
    expect(invalidRef.ports.audit).not.toHaveBeenCalled();
  });
  it('validates, audits, and returns the same primitive property snapshots', async () => {
    const value = fixture();
    const once = (object: object, property: string, first: unknown, later: unknown) => {
      const getter = vi.fn().mockReturnValueOnce(first).mockReturnValue(later);
      Object.defineProperty(object, property, { get: getter });
      return getter;
    };
    const getters = [
      once(value, 'tenantId', 'tenant', 'secret'),
      once(value, 'actorId', 'actor', 'secret'),
      once(value, 'expiresAt', Date.now() + 10_000, 0),
      once(value.permitted[0]!, 'modelId', 'model-a', 'secret'),
      once(value.permitted[0]!, 'modelVersion', 1, 99),
      once(value.metadata[0]!, 'modelId', 'model-a', 'secret'),
      once(value.metadata[0]!, 'modelVersion', 1, 99),
      once(value.metadata[0]!, 'tenantId', 'tenant', 'secret'),
      once(value.metadata[0]!.capabilities, '0', 'streaming', 'secret'),
    ];
    const { catalog, ports } = setup(value);
    await expect(catalog.list()).resolves.toEqual([
      { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] },
    ]);
    expect(vi.mocked(ports.audit).mock.calls[0]![0]).toEqual({
      tenantId: 'tenant',
      actorId: 'actor',
      references: [{ modelId: 'model-a', modelVersion: 1 }],
    });
    for (const getter of getters) expect(getter).toHaveBeenCalledOnce();
  });
  it('audits and returns the complete dense permitted subset', async () => {
    const value = fixture();
    value.permitted.push({ modelId: 'model-b', modelVersion: 2 });
    value.metadata.unshift({
      tenantId: 'tenant',
      modelId: 'model-b',
      modelVersion: 2,
      capabilities: ['streaming', 'structuredOutput'],
    });
    const { catalog, ports } = setup(value);
    await expect(catalog.list()).resolves.toEqual([
      { modelId: 'model-b', modelVersion: 2, capabilities: ['streaming', 'structuredOutput'] },
      { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] },
    ]);
    expect(ports.audit).toHaveBeenCalledOnce();
    expect(vi.mocked(ports.audit).mock.calls[0]![0].references).toEqual(value.permitted);
  });
  it('requires authority and committed audit, without exposing their errors', async () => {
    const { ports, catalog } = setup();
    vi.mocked(ports.resolve).mockRejectedValueOnce(new Error('secret authority'));
    await expect(catalog.list()).rejects.toThrow(/^Catalog unavailable$/);
    vi.mocked(ports.audit).mockResolvedValueOnce({ committed: false } as unknown as {
      committed: true;
    });
    await expect(catalog.list()).rejects.toBeInstanceOf(CatalogUnavailableError);
    vi.mocked(ports.audit).mockRejectedValueOnce(new Error('secret audit'));
    await expect(catalog.list()).rejects.toThrow(/^Catalog unavailable$/);
  });
  it('accepts an explicit audited empty subset', async () => {
    const value = fixture();
    value.permitted = [];
    value.metadata = [];
    const { catalog, ports } = setup(value);
    expect(await catalog.list()).toEqual([]);
    expect(ports.audit).toHaveBeenCalledOnce();
  });
  it('never succeeds after decision expiry during audit', async () => {
    vi.useFakeTimers();
    try {
      const value = fixture();
      value.expiresAt = Date.now() + 20;
      const { ports, catalog } = setup(value);
      vi.mocked(ports.audit).mockImplementation(async () => {
        await vi.advanceTimersByTimeAsync(20);
        return { committed: true };
      });
      await expect(catalog.list()).rejects.toThrow('Catalog unavailable');
    } finally {
      vi.useRealTimers();
    }
  });
  it('aborts the wait and holds the concurrency slot until the port settles', async () => {
    let finish!: (value: ReturnType<typeof fixture>) => void;
    const ports: CatalogPorts = {
      resolve: vi.fn(
        () =>
          new Promise<Awaited<ReturnType<CatalogPorts['resolve']>>>((resolve) => {
            finish = resolve;
          }),
      ),
      audit: vi.fn().mockResolvedValue({ committed: true }),
    };
    const catalog = createModelRegistryCatalog(ports, { timeoutMs: 1000, maxConcurrency: 1 });
    const controller = new AbortController();
    const pending = catalog.list(controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('Catalog unavailable');
    await expect(catalog.list()).rejects.toThrow('Catalog unavailable');
    finish(fixture());
    await vi.waitFor(() => expect(ports.resolve).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = catalog.list();
    expect(ports.resolve).toHaveBeenCalledTimes(2);
    await expect(second).rejects.toThrow('Catalog unavailable'); // second unresolved port times out
  });
  it('uses the once-read validated configuration for timeout and retained concurrency', async () => {
    vi.useFakeTimers();
    try {
      let finish!: (value: Awaited<ReturnType<CatalogPorts['resolve']>>) => void;
      const ports: CatalogPorts = {
        resolve: vi
          .fn()
          .mockImplementationOnce(
            () =>
              new Promise<Awaited<ReturnType<CatalogPorts['resolve']>>>((resolve) => {
                finish = resolve;
              }),
          )
          .mockResolvedValue(fixture()),
        audit: vi.fn().mockResolvedValue({ committed: true }),
      };
      const timeout = vi.fn().mockReturnValueOnce(10).mockReturnValue(30_000);
      const concurrency = vi.fn().mockReturnValueOnce(1).mockReturnValue(Infinity);
      const catalog = createModelRegistryCatalog(ports, {
        get timeoutMs() {
          return timeout();
        },
        get maxConcurrency() {
          return concurrency();
        },
      });
      const pending = catalog.list();
      const rejected = expect(pending).rejects.toThrow(/^Catalog unavailable$/);
      await expect(catalog.list()).rejects.toThrow(/^Catalog unavailable$/);
      expect(ports.resolve).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(9);
      expect(vi.mocked(ports.resolve).mock.calls[0]![0].aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
      expect(vi.mocked(ports.resolve).mock.calls[0]![0].aborted).toBe(true);
      await expect(catalog.list()).rejects.toThrow(/^Catalog unavailable$/);
      expect(ports.resolve).toHaveBeenCalledOnce();
      finish(fixture());
      await vi.advanceTimersByTimeAsync(0);
      await expect(catalog.list()).resolves.toEqual([
        { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] },
      ]);
      expect(ports.resolve).toHaveBeenCalledTimes(2);
      expect(timeout).toHaveBeenCalledOnce();
      expect(concurrency).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it('times out an unresolved port and forwards cancellation', async () => {
    vi.useFakeTimers();
    try {
      let finish!: (value: Awaited<ReturnType<CatalogPorts['resolve']>>) => void;
      const ports: CatalogPorts = {
        resolve: vi
          .fn()
          .mockImplementationOnce(
            () =>
              new Promise<Awaited<ReturnType<CatalogPorts['resolve']>>>((resolve) => {
                finish = resolve;
              }),
          )
          .mockResolvedValue(fixture()),
        audit: vi.fn().mockResolvedValue({ committed: true }),
      };
      const catalog = createModelRegistryCatalog(ports, { timeoutMs: 10, maxConcurrency: 1 });
      const pending = catalog.list();
      const rejected = expect(pending).rejects.toThrow('Catalog unavailable');
      const settled = vi.fn();
      void pending.then(settled, settled);
      const signal = vi.mocked(ports.resolve).mock.calls[0]![0];
      expect(signal).toBeInstanceOf(AbortSignal);
      await vi.advanceTimersByTimeAsync(9);
      expect(signal.aborted).toBe(false);
      expect(settled).not.toHaveBeenCalled();
      await expect(catalog.list()).rejects.toThrow('Catalog unavailable');
      expect(ports.resolve).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
      expect(signal.aborted).toBe(true);
      expect(settled).toHaveBeenCalledOnce();
      await expect(catalog.list()).rejects.toThrow('Catalog unavailable');
      expect(ports.resolve).toHaveBeenCalledOnce();
      expect(ports.audit).not.toHaveBeenCalled();
      finish(fixture());
      await vi.advanceTimersByTimeAsync(0);
      expect(ports.audit).not.toHaveBeenCalled();
      // Slot reuse is independent of the wall-clock scheduling of the test runner.
      await expect(catalog.list()).resolves.toEqual([
        { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] },
      ]);
      expect(ports.resolve).toHaveBeenCalledTimes(2);
      expect(ports.audit).toHaveBeenCalledOnce();
      const nextSignal = vi.mocked(ports.resolve).mock.calls[1]![0];
      expect(nextSignal).not.toBe(signal);
      expect(nextSignal.aborted).toBe(false);
      expect(vi.mocked(ports.audit).mock.calls[0]![1]).toBe(nextSignal);
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([9, 10])(
    'checks the synthetic Date.now deadline after audit at %i ms',
    async (elapsed) => {
      vi.useFakeTimers();
      try {
        const start = Date.now();
        const { ports } = setup();
        const catalog = createModelRegistryCatalog(ports, { timeoutMs: 10, maxConcurrency: 1 });
        let abortedDuringAudit: boolean | undefined;
        vi.mocked(ports.audit).mockImplementation(async (_input, signal) => {
          // Model a delayed continuation without running the cancellation timer.
          vi.setSystemTime(start + elapsed);
          abortedDuringAudit = signal.aborted;
          return { committed: true };
        });
        const result = catalog.list();
        if (elapsed < 10) {
          await expect(result).resolves.toEqual([
            { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] },
          ]);
        } else {
          await expect(result).rejects.toThrow('Catalog unavailable');
        }
        expect(ports.resolve).toHaveBeenCalledOnce();
        expect(ports.audit).toHaveBeenCalledOnce();
        // Asserted outside the port: the catalog sanitizes errors thrown inside ports.
        expect(abortedDuringAudit).toBe(false);
        expect(vi.mocked(ports.resolve).mock.calls[0]![0].aborted).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it.each([9, 10])(
    'checks the synthetic Date.now deadline after resolve at %i ms',
    async (elapsed) => {
      vi.useFakeTimers();
      try {
        const start = Date.now();
        const { ports } = setup();
        const catalog = createModelRegistryCatalog(ports, { timeoutMs: 10, maxConcurrency: 1 });
        const value = fixture();
        let abortedDuringResolve: boolean | undefined;
        vi.mocked(ports.resolve).mockImplementation(async (signal) => {
          // Model a delayed resolve continuation without running the cancellation timer.
          vi.setSystemTime(start + elapsed);
          abortedDuringResolve = signal.aborted;
          return value;
        });
        const result = catalog.list();
        if (elapsed < 10) {
          await expect(result).resolves.toEqual([
            { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] },
          ]);
          expect(ports.audit).toHaveBeenCalledOnce();
        } else {
          await expect(result).rejects.toThrow('Catalog unavailable');
          // An expired decision is never audited as a successful catalog read.
          expect(ports.audit).not.toHaveBeenCalled();
        }
        // Asserted outside the port: the catalog sanitizes errors thrown inside ports.
        expect(abortedDuringResolve).toBe(false);
        expect(ports.resolve).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
