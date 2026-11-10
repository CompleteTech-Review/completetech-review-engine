import type { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  worker: undefined as unknown as EventEmitter & { terminate: ReturnType<typeof vi.fn> },
  workerData: undefined as unknown,
}));
vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    Worker: class extends EventEmitter {
      terminate = vi.fn(() => {
        this.emit('error', new Error('late error'));
        return Promise.resolve(0);
      });
      constructor(_entry: URL, options: { workerData: unknown }) {
        super();
        state.workerData = options.workerData;
        state.worker = this;
      }
    },
  };
});
import { extractAnchors } from '../src/fingerprint-anchor.js';

const files = [{ path: 'a.js', content: 'eval(1);' }];
const specs = [{ file: 'a.js', rule: 'security/no-eval', line: 1 }];
afterEach(() => vi.useRealTimers());
describe('worker host protocol', () => {
  it('sends only bounded identity fields and source fields to the worker', async () => {
    const file = { ...files[0]!, unused: 'private file data' };
    const spec = { ...specs[0]!, title: 'private title', body: 'private body' };
    const promise = extractAnchors([file], [spec]);
    expect(state.workerData).toEqual({
      files,
      specs: [{ ...specs[0], column: undefined, discriminator: undefined }],
      mock: false,
    });
    state.worker.emit('message', { result: [{ line: 1, anchor: 'a', discriminator: 'd' }] });
    await expect(promise).resolves.toHaveLength(1);
  });
  it('absorbs a second synchronous error after the once listener is consumed', async () => {
    const promise = extractAnchors(files, specs);
    expect(() => state.worker.emit('error', new Error('first'))).not.toThrow();
    await expect(promise).rejects.toThrow('RESOURCE_LIMIT');
    expect(state.worker.terminate).toHaveBeenCalledOnce();
  });
  it.each([
    ['missing result', {}],
    ['non-array', { result: {} }],
    ['wrong length', { result: [] }],
    ['sparse entry', { result: Array(1) }],
    ['null entry', { result: [null] }],
    ['primitive entry', { result: [3] }],
    ['missing fields', { result: [{}] }],
    ['non-numeric line', { result: [{ line: '1', anchor: 'a', discriminator: 'd' }] }],
    ['fractional line', { result: [{ line: 1.5, anchor: 'a', discriminator: 'd' }] }],
    ['zero line', { result: [{ line: 0, anchor: 'a', discriminator: 'd' }] }],
    ['line past source', { result: [{ line: 2, anchor: 'a', discriminator: 'd' }] }],
    ['missing anchor', { result: [{ line: 1, discriminator: 'd' }] }],
    ['non-string anchor', { result: [{ line: 1, anchor: 42, discriminator: 'd' }] }],
    ['empty anchor', { result: [{ line: 1, anchor: '', discriminator: 'd' }] }],
    ['oversize anchor', { result: [{ line: 1, anchor: 'a'.repeat(65537), discriminator: 'd' }] }],
    ['missing discriminator', { result: [{ line: 1, anchor: 'a' }] }],
    ['non-string discriminator', { result: [{ line: 1, anchor: 'a', discriminator: 42 }] }],
    ['empty discriminator', { result: [{ line: 1, anchor: 'a', discriminator: '' }] }],
    [
      'oversize discriminator',
      { result: [{ line: 1, anchor: 'a', discriminator: 'x'.repeat(65537) }] },
    ],
  ])('rejects %s', async (_name, message) => {
    const promise = extractAnchors(files, specs);
    state.worker.emit('message', message);
    await expect(promise).rejects.toThrow('UNANCHORABLE');
    expect(state.worker.terminate).toHaveBeenCalledOnce();
  });
  it('accepts null only for mock requests and accepts valid bounds', async () => {
    const empty = extractAnchors(files, specs, true);
    state.worker.emit('message', { result: [null] });
    await expect(empty).resolves.toEqual([null]);
    const valid = extractAnchors(files, specs);
    const item = { line: 1, anchor: 'a'.repeat(65536), discriminator: 'd'.repeat(65536) };
    state.worker.emit('message', { result: [item] });
    await expect(valid).resolves.toEqual([item]);
  });
  it('maps a worker resource error to a typed resource failure', async () => {
    const promise = extractAnchors(files, specs);
    state.worker.emit('message', { error: 'RESOURCE_LIMIT' });
    await expect(promise).rejects.toThrow('RESOURCE_LIMIT');
  });
  it('terminates a hung worker and absorbs an error during termination', async () => {
    vi.useFakeTimers();
    const promise = extractAnchors(files, specs);
    const rejection = expect(promise).rejects.toThrow('RESOURCE_LIMIT');
    await vi.advanceTimersByTimeAsync(5000);
    await rejection;
    expect(state.worker.terminate).toHaveBeenCalledOnce();
  });
  it('settles once on a crash and releases admission', async () => {
    const promise = extractAnchors(files, specs);
    state.worker.emit('error', new Error('crash'));
    state.worker.emit('exit', 1);
    await expect(promise).rejects.toThrow('RESOURCE_LIMIT');
    expect(state.worker.terminate).toHaveBeenCalledOnce();
    const next = extractAnchors(files, specs);
    state.worker.emit('message', { result: [{ line: 1, anchor: 'a', discriminator: 'd' }] });
    await expect(next).resolves.toHaveLength(1);
  });
});
