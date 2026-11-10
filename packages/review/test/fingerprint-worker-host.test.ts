import type { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  worker: undefined as unknown as EventEmitter & { terminate: ReturnType<typeof vi.fn> },
}));
vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    Worker: class extends EventEmitter {
      terminate = vi.fn(async () => {
        this.emit('error', new Error('late error'));
        return 0;
      });
      constructor() {
        super();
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
  it.each([
    [],
    [null],
    [{}],
    [{ line: 2, anchor: 'a', discriminator: 'd' }],
    [{ line: 1, anchor: '', discriminator: 'd' }],
    [{ line: 1, anchor: 'a', discriminator: 'x'.repeat(65537) }],
  ])('rejects malformed result %j', async (...result) => {
    const promise = extractAnchors(files, specs);
    state.worker.emit('message', { result });
    await expect(promise).rejects.toThrow('UNANCHORABLE');
    expect(state.worker.terminate).toHaveBeenCalledOnce();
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
