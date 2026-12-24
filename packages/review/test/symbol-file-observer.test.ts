import { describe, expect, it } from 'vitest';
import { observeSymbolFile } from '../src/index.js';

const base = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  runId: '22222222-2222-4222-8222-222222222222',
  snapshotId: '33333333-3333-4333-8333-333333333333',
  headSha: 'a'.repeat(40),
  captureContentHash: 'b'.repeat(64),
  path: 'a.ts',
  content: 'function f() {}',
};
describe('one-file syntax observation', () => {
  it('terminates an active observation on cancellation and releases its slot', async () => {
    const controller = new AbortController();
    const pending = observeSymbolFile(base, controller.signal);
    controller.abort(new Error('cancelled observation'));
    await expect(pending).rejects.toThrow('cancelled observation');
    expect((await observeSymbolFile(base)).symbols).toHaveLength(1);
    await expect(observeSymbolFile(base, controller.signal)).rejects.toThrow(
      'cancelled observation',
    );
  });
  it('uses the literal LF-domain ID oracle and freezes detached output', async () => {
    const data = { ...base };
    const pending = observeSymbolFile(data);
    data.content = 'changed';
    const result = await pending;
    expect(result.symbols).toEqual([
      {
        id: '12eb1bbb656c924b95652982b1cd2fbc1c17d1bb83b6a98a4030f4ce06a8e261',
        file: 'a.ts',
        kind: 'function',
        label: 'f',
        startLine: 1,
        endLine: 1,
      },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.binding)).toBe(true);
    expect(Object.isFrozen(result.symbols)).toBe(true);
    expect(Object.isFrozen(result.symbols[0])).toBe(true);
  });
  it('accepts empty supported text and rejects unsupported extensions', async () => {
    const result = await observeSymbolFile({ ...base, content: '' });
    expect(result.symbols).toEqual([]);
    expect(result.sourceDigest).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    await expect(observeSymbolFile({ ...base, path: 'a.json' })).rejects.toMatchObject({
      reason: 'unsupported',
    });
  });
  it('pins multibyte bytes, CRLF and lone CR positions independently', async () => {
    const result = await observeSymbolFile({
      ...base,
      content: '// é\r\nconst x=1;\rfunction y() {}',
    });
    expect(result.sourceDigest).toBe(
      '8c153361f750e6f9a6894049cd490c48d29ea15a560e270c7c3f1ec02cab4602',
    );
    expect(result.symbols).toEqual([
      {
        id: '3975a548c5c554d2be1bd4e052e58a137375ca7fd36251fcbd5cc3e7bd72064e',
        file: 'a.ts',
        kind: 'variable',
        label: 'x',
        startLine: 2,
        endLine: 2,
      },
      {
        id: 'd8d0e015221105d03d41b71ed21c7fd098a84212f60a92bf12660e4cfcd1bbca',
        file: 'a.ts',
        kind: 'function',
        label: 'y',
        startLine: 3,
        endLine: 3,
      },
    ]);
  });
  it('observes declarations only and returns deterministic sorted IDs', async () => {
    const content =
      'import {x} from "x";\nfunction f() {}\nclass C {}\ninterface I {}\ntype T = string;\nenum E { A }\nconst x=1, y=2;\nnamespace N { export class Hidden {} }';
    const a = await observeSymbolFile({ ...base, content });
    const b = await observeSymbolFile({ ...base, content });
    expect(a).toEqual(b);
    expect(a.symbols.map((x) => x.label).sort()).toEqual(['C', 'E', 'I', 'T', 'f', 'x', 'y']);
    expect(a.symbols.map((x) => x.id)).toEqual(a.symbols.map((x) => x.id).sort());
  });
  it.each(['const {x} = y;', 'export default function() {}', 'function f() {}\nfunction f() {}'])(
    'rejects unsupported declarations: %s',
    async (content) => {
      await expect(observeSymbolFile({ ...base, content })).rejects.toMatchObject({
        reason: 'unsupported',
      });
    },
  );
  it('rejects malformed shapes without invoking accessors and normalizes proxy traps', async () => {
    let called = false;
    const withGetter = { ...base };
    Object.defineProperty(withGetter, 'content', {
      enumerable: true,
      get() {
        called = true;
        return 'x';
      },
    });
    await expect(observeSymbolFile(withGetter)).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(called).toBe(false);
    await expect(
      observeSymbolFile(
        new Proxy(base, {
          ownKeys() {
            throw Error('private');
          },
        }),
      ),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(observeSymbolFile({ ...base, path: '../secret.ts' })).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    await expect(observeSymbolFile({ ...base, content: '\ud800' })).rejects.toMatchObject({
      reason: 'invalid_input',
    });
  });
  it('rejects over-limit input before worker admission', async () => {
    await expect(observeSymbolFile({ ...base, content: 'x'.repeat(524289) })).rejects.toMatchObject(
      { reason: 'resource_limit' },
    );
    await expect(observeSymbolFile({ ...base, path: 'x'.repeat(4097) })).rejects.toMatchObject({
      reason: 'resource_limit',
    });
  });
  it('maps parser diagnostics to unavailable', async () => {
    await expect(observeSymbolFile({ ...base, content: 'function f( {' })).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });
});

describe('observer worker ownership', () => {
  it('does not release admission while termination is pending', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    let finishTermination!: (value: number) => void;
    const termination = new Promise<number>((resolve) => {
      finishTermination = resolve;
    });
    const workers: Array<{ listeners: Record<string, (value?: unknown) => void> }> = [];
    vi.doMock('node:worker_threads', () => ({
      Worker: class {
        listeners: Record<string, (value?: unknown) => void> = {};
        constructor() {
          workers.push(this);
        }
        on(name: string, fn: (value?: unknown) => void) {
          this.listeners[name] = fn;
          return this;
        }
        terminate() {
          return termination;
        }
      },
    }));
    try {
      const { observeSymbolFile: observe } = await import('../src/symbol-file-observer.js');
      const promises = Array.from({ length: 4 }, () => observe({ ...base, content: '' }));
      for (const worker of workers) worker.listeners.message?.({ items: [] });
      await expect(observe({ ...base, content: '' })).rejects.toMatchObject({
        reason: 'resource_limit',
      });
      let done = false;
      void promises[0]!.then(() => {
        done = true;
      });
      await Promise.resolve();
      expect(done).toBe(false);
      finishTermination(0);
      await Promise.all(promises);
    } finally {
      vi.doUnmock('node:worker_threads');
      vi.resetModules();
    }
  });
  it('quarantines a slot after rejected termination', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    const workers: Array<{ listeners: Record<string, (value?: unknown) => void> }> = [];
    vi.doMock('node:worker_threads', () => ({
      Worker: class {
        listeners: Record<string, (value?: unknown) => void> = {};
        constructor() {
          workers.push(this);
        }
        on(name: string, fn: (value?: unknown) => void) {
          this.listeners[name] = fn;
          return this;
        }
        terminate() {
          return Promise.reject(Error('private'));
        }
      },
    }));
    try {
      const { observeSymbolFile: observe } = await import('../src/symbol-file-observer.js');
      const promises = Array.from({ length: 4 }, () => observe({ ...base, content: '' }));
      for (const worker of workers) worker.listeners.message?.({ items: [] });
      for (const promise of promises)
        await expect(promise).rejects.toMatchObject({ reason: 'unavailable' });
      await expect(observe({ ...base, content: '' })).rejects.toMatchObject({
        reason: 'resource_limit',
      });
    } finally {
      vi.doUnmock('node:worker_threads');
      vi.resetModules();
    }
  });
});

describe('source repair regressions', () => {
  it('normalizes every caller reflection failure without inspecting the thrown value or creating workers', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    const construct = vi.fn();
    vi.doMock('node:worker_threads', () => ({
      Worker: class {
        constructor() {
          construct();
        }
      },
    }));
    try {
      const { observeSymbolFile: observe, SymbolFileError: ExportedError } =
        await import('../src/symbol-file-observer.js');
      const modified = new ExportedError('resource_limit');
      modified.message = 'private sentinel';
      const hostile = new Proxy(
        {},
        {
          getPrototypeOf() {
            throw Error('private nested');
          },
        },
      );
      for (const thrown of [modified, hostile])
        for (const trap of ['getPrototypeOf', 'ownKeys', 'getOwnPropertyDescriptor'] as const) {
          const proxy = new Proxy(
            { ...base },
            {
              [trap]() {
                throw thrown;
              },
            },
          );
          const result: unknown = await observe(proxy).catch((e: unknown) => e);
          expect(result).not.toBe(thrown);
          expect(result).toMatchObject({
            reason: 'invalid_input',
            message: 'Symbol file invalid_input',
          });
          expect((result as Error & { cause?: unknown }).cause).toBeUndefined();
          expect(String(result)).not.toContain('private');
        }
      expect(construct).not.toHaveBeenCalled();
      await expect(observe({ ...base, content: 'x'.repeat(524289) })).rejects.toMatchObject({
        reason: 'resource_limit',
      });
      await expect(observe({ ...base, path: 'a.json' })).rejects.toMatchObject({
        reason: 'unsupported',
      });
    } finally {
      vi.doUnmock('node:worker_threads');
      vi.resetModules();
    }
  });
  it('pins Unicode line separators and end offsets', async () => {
    const result = await observeSymbolFile({
      ...base,
      content: 'const a=1;\u2028const b=2;\u2029',
    });
    expect(result.sourceDigest).toBe(
      'f71f6a17ec3d55bd69d62df4648a6454284057acf821ada1494e1322df7ea8af',
    );
    expect(result.symbols).toEqual([
      {
        id: '1f6bcbd5e3ec1e2682d11adda68101497e417e3ecf65c666fcbbca0919ad7160',
        file: 'a.ts',
        kind: 'variable',
        label: 'b',
        startLine: 2,
        endLine: 2,
      },
      {
        id: '791d77af5779eb4eca8a8dfa9289994c88d1061c796bfed7eb8d845e9f19f05c',
        file: 'a.ts',
        kind: 'variable',
        label: 'a',
        startLine: 1,
        endLine: 1,
      },
    ]);
  });
  it('quarantines synchronous termination throws and settles only once', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    const workers: Array<{
      listeners: Record<string, (v?: unknown) => void>;
      terminate: ReturnType<typeof vi.fn>;
    }> = [];
    vi.doMock('node:worker_threads', () => ({
      Worker: class {
        listeners: Record<string, (v?: unknown) => void> = {};
        terminate = vi.fn(() => {
          throw Error('private terminate');
        });
        constructor() {
          workers.push(this);
        }
        on(name: string, fn: (v?: unknown) => void) {
          this.listeners[name] = fn;
          return this;
        }
      },
    }));
    try {
      const { observeSymbolFile: observe } = await import('../src/symbol-file-observer.js');
      const pending = Array.from({ length: 4 }, () => observe({ ...base, content: '' }));
      const checks = pending.map((p) =>
        expect(p).rejects.toMatchObject({
          reason: 'unavailable',
          message: 'Symbol file unavailable',
        }),
      );
      for (const worker of workers) {
        worker.listeners.message?.({ items: [] });
        worker.listeners.error?.(Error('private'));
        worker.listeners.exit?.();
      }
      await Promise.all(checks);
      for (const worker of workers) expect(worker.terminate).toHaveBeenCalledTimes(1);
      await expect(observe({ ...base, content: '' })).rejects.toMatchObject({
        reason: 'resource_limit',
      });
    } finally {
      vi.doUnmock('node:worker_threads');
      vi.resetModules();
    }
  });
  it('rejects malformed protocol and ignores later deadline/error events', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    vi.useFakeTimers();
    const workers: Array<{
      listeners: Record<string, (v?: unknown) => void>;
      terminate: ReturnType<typeof vi.fn>;
    }> = [];
    vi.doMock('node:worker_threads', () => ({
      Worker: class {
        listeners: Record<string, (v?: unknown) => void> = {};
        terminate = vi.fn(async () => 0);
        constructor() {
          workers.push(this);
        }
        on(name: string, fn: (v?: unknown) => void) {
          this.listeners[name] = fn;
          return this;
        }
      },
    }));
    try {
      const { observeSymbolFile: observe } = await import('../src/symbol-file-observer.js');
      const pending = observe({ ...base, content: '' });
      const assertion = expect(pending).rejects.toMatchObject({ reason: 'unavailable' });
      workers[0]!.listeners.message?.({ items: [{ kind: 'function' }] });
      workers[0]!.listeners.error?.(Error('private'));
      await vi.advanceTimersByTimeAsync(5000);
      await assertion;
      expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
      const later = observe({ ...base, content: '' });
      const laterCheck = expect(later).rejects.toMatchObject({ reason: 'unavailable' });
      await vi.advanceTimersByTimeAsync(5000);
      workers[1]!.listeners.message?.({ items: [] });
      workers[1]!.listeners.exit?.();
      await laterCheck;
      expect(workers[1]!.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      vi.doUnmock('node:worker_threads');
      vi.resetModules();
    }
  });
});
