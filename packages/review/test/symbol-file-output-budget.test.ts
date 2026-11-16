import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { observeSymbolFile as observeSymbolFileType } from '../src/symbol-file-observer.js';

const base = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  runId: '22222222-2222-4222-8222-222222222222',
  snapshotId: '33333333-3333-4333-8333-333333333333',
  headSha: 'a'.repeat(40),
  captureContentHash: 'b'.repeat(64),
  path: 'a.ts',
  content: 'x'.repeat(1000),
};

const limit = 1048576;
type Item = {
  kind: string;
  label: string;
  start: number;
  end: number;
  startLine: number;
  endLine: number;
};
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

// This serializer is an oracle for the public envelope, not an internal budget helper.
function envelope(input: typeof base, items: Item[]) {
  const { tenantId, runId, snapshotId, headSha, captureContentHash, path, content } = input;
  const symbols = items
    .map(({ kind, label, start, end, startLine, endLine }) => ({
      id: hash('ctr-symbol-file-item-v1\n' + JSON.stringify([path, kind, label, start, end])),
      file: path,
      kind,
      label,
      startLine,
      endLine,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    formatVersion: 1,
    scope: 'supplied-head-file',
    binding: { tenantId, runId, snapshotId, headSha, captureContentHash, path },
    parser: 'typescript-5.9.3',
    sourceDigest: hash(content),
    symbols,
  };
}
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

function budgetFixture() {
  const items: Item[] = Array.from({ length: 1000 }, (_, i) => ({
    kind: 'variable',
    label: `v${i}`,
    start: i,
    end: i + 1,
    startLine: 1,
    endLine: 1,
  }));
  const remaining = limit - bytes(envelope(base, items));
  const pathGrowth = Math.floor(remaining / (items.length + 1));
  const labelGrowth = remaining % (items.length + 1);
  expect(remaining).toBeGreaterThanOrEqual(0);
  const input = { ...base, path: `a${'p'.repeat(pathGrowth)}.ts` };
  items[0]!.label += 'z'.repeat(labelGrowth);
  expect(Buffer.byteLength(input.path)).toBeLessThanOrEqual(4096);
  expect(Buffer.byteLength(items[0]!.label)).toBeLessThanOrEqual(1024);
  expect(bytes(envelope(input, items))).toBe(limit);
  return { input, items };
}

type FakeWorker = {
  listeners: Record<string, (value?: unknown) => void>;
  terminate: ReturnType<typeof vi.fn>;
};

async function withFakeWorker(
  run: (observe: typeof observeSymbolFileType, workers: FakeWorker[]) => Promise<void>,
) {
  vi.resetModules();
  const workers: FakeWorker[] = [];
  vi.doMock('node:worker_threads', () => ({
    Worker: class {
      listeners: Record<string, (value?: unknown) => void> = {};
      terminate = vi.fn(async () => 0);
      constructor() {
        workers.push(this);
      }
      on(name: string, fn: (value?: unknown) => void) {
        this.listeners[name] = fn;
        return this;
      }
    },
  }));
  try {
    const { observeSymbolFile } = await import('../src/symbol-file-observer.js');
    await run(observeSymbolFile, workers);
  } finally {
    vi.doUnmock('node:worker_threads');
    vi.resetModules();
  }
}

describe('fake worker parent protocol and public output budget', () => {
  it('accepts exactly the encoded public budget and rejects one byte over', async () => {
    await withFakeWorker(async (observe, workers) => {
      const { input, items } = budgetFixture();
      const expected = envelope(input, items);
      const exact = observe(input);
      const exactCheck = expect(exact).resolves.toEqual(expected);
      expect(workers).toHaveLength(1);
      workers[0]!.listeners.message?.({ items });
      await exactCheck;
      expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);

      const overItems = items.map((item) => ({ ...item }));
      overItems[0]!.label += 'z';
      expect(Buffer.byteLength(overItems[0]!.label)).toBeLessThanOrEqual(1024);
      expect(bytes(envelope(input, overItems))).toBe(limit + 1);
      const over = observe(input);
      const overCheck = expect(over).rejects.toMatchObject({
        reason: 'resource_limit',
        message: 'Symbol file resource_limit',
      });
      expect(workers).toHaveLength(2);
      workers[1]!.listeners.message?.({ items: overItems });
      await overCheck;
      expect(workers[1]!.terminate).toHaveBeenCalledTimes(1);
    });
  });

  it('rejects malformed item packets with fixed unavailable', async () => {
    await withFakeWorker(async (observe, workers) => {
      const valid: Item = {
        kind: 'variable',
        label: 'v',
        start: 0,
        end: 1,
        startLine: 1,
        endLine: 1,
      };
      const packets: unknown[] = [
        { items: [valid, { ...valid }] },
        { items: [{ ...valid, kind: 'method' }] },
        { items: [{ ...valid, startLine: 2 }] },
        { items: [{ ...valid, end: base.content.length + 1 }] },
        { items: [{ ...valid, extra: true }] },
        { items: [valid], extra: true },
      ];
      for (const packet of packets) {
        const pending = observe(base);
        const check = expect(pending).rejects.toMatchObject({
          reason: 'unavailable',
          message: 'Symbol file unavailable',
        });
        const worker = workers[workers.length - 1]!;
        worker.listeners.message?.(packet);
        await check;
        expect(worker.terminate).toHaveBeenCalledTimes(1);
      }
    });
  });
});
