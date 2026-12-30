import { describe, expect, it } from 'vitest';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

const key = (toolId: string, blob = 'b') => ({
  tenantId: 'tenant-a',
  toolId,
  version: '1.0.0',
  configDigest: 'a'.repeat(64),
  blobDigest: blob.repeat(64),
});
const bytes = (...values: number[]) => Uint8Array.from(values);

describe('cache byte view accounting', () => {
  it('retains only a Buffer slice view and accounts for its exact bytes', () => {
    const store = new MemoryToolResultStore(5);
    const first = key('first');
    const second = key('second');
    const backing = Buffer.from([91, 1, 2, 3, 92]);
    const view = backing.subarray(1, 4);

    expect(store.put(first, view)).toBe(true);
    expect(store.bytesUsed).toBe(3);
    expect(store.put(second, bytes(4, 5))).toBe(true);
    expect(store.bytesUsed).toBe(5);
    expect(store.get(first)).toEqual(bytes(1, 2, 3));
    expect(store.bytesUsed).toBe(5);
    expect(store.get(second)).toEqual(bytes(4, 5));
    expect(store.metrics('first')).toEqual({ hits: 1, misses: 0, evictions: 0 });
    expect(store.metrics('second')).toEqual({ hits: 1, misses: 0, evictions: 0 });
  });

  it('ignores longer and empty iterators and validates before replacing or evicting', () => {
    const store = new MemoryToolResultStore(5);
    const first = key('first');
    const second = key('second');
    const third = key('third');
    expect(store.put(first, bytes(1, 2))).toBe(true);
    expect(store.bytesUsed).toBe(2);
    expect(store.put(second, bytes(3, 4, 5))).toBe(true);
    expect(store.bytesUsed).toBe(5);

    const longer = bytes(7, 8);
    Object.defineProperty(longer, Symbol.iterator, {
      value: function* () {
        yield 70;
        yield 80;
        yield 90;
        yield 100;
      },
    });
    expect(store.put(first, longer)).toBe(true);
    expect(store.bytesUsed).toBe(5);
    expect(store.get(first)).toEqual(bytes(7, 8));
    expect(store.metrics('first').evictions).toBe(0);
    expect(store.metrics('second').evictions).toBe(0);

    const emptyIterator = bytes(6, 7, 8);
    Object.defineProperty(emptyIterator, Symbol.iterator, { value: function* () {} });
    expect(store.put(second, emptyIterator)).toBe(true);
    expect(store.bytesUsed).toBe(5);
    expect(store.get(second)).toEqual(bytes(6, 7, 8));
    expect(store.metrics('first').evictions).toBe(0);
    expect(store.metrics('second').evictions).toBe(0);

    const oversizedIterator = bytes(1, 2, 3, 4, 5, 6);
    Object.defineProperty(oversizedIterator, Symbol.iterator, {
      value: function* () {
        yield 1;
      },
    });
    expect(store.put(second, oversizedIterator)).toBe(false);
    expect(store.bytesUsed).toBe(5);
    expect(store.get(first)).toEqual(bytes(7, 8));
    expect(store.get(second)).toEqual(bytes(6, 7, 8));
    expect(store.metrics('first')).toEqual({ hits: 2, misses: 0, evictions: 0 });
    expect(store.metrics('second')).toEqual({ hits: 2, misses: 0, evictions: 0 });

    expect(store.put(third, bytes(9))).toBe(true);
    expect(store.bytesUsed).toBe(4);
    expect(store.get(first)).toBeUndefined();
    expect(store.get(second)).toEqual(bytes(6, 7, 8));
    expect(store.get(third)).toEqual(bytes(9));
    expect(store.metrics('first').evictions).toBe(1);
    expect(store.metrics('second').evictions).toBe(0);
    expect(store.metrics('third').evictions).toBe(0);
  });

  it('keeps its insertion snapshot when the backing array changes', () => {
    const store = new MemoryToolResultStore(4);
    const backing = bytes(0, 11, 12, 0);
    const view = new Uint8Array(backing.buffer, 1, 2);
    expect(store.put(key('snapshot'), view)).toBe(true);
    expect(store.bytesUsed).toBe(2);
    backing[1] = 99;
    backing[2] = 98;
    expect(store.get(key('snapshot'))).toEqual(bytes(11, 12));
    expect(store.bytesUsed).toBe(2);
    expect(store.metrics('snapshot')).toEqual({ hits: 1, misses: 0, evictions: 0 });
  });

  it('refuses an oversized replacement without changing a full cache or its LRU order', () => {
    const store = new MemoryToolResultStore(4);
    const first = key('first');
    const second = key('second');
    const replacement = key('replacement');
    expect(store.put(first, bytes(1, 2))).toBe(true);
    expect(store.bytesUsed).toBe(2);
    expect(store.put(second, bytes(3, 4))).toBe(true);
    expect(store.bytesUsed).toBe(4);
    expect(store.put(first, bytes(8, 9, 10, 11, 12))).toBe(false);
    expect(store.bytesUsed).toBe(4);
    expect(store.get(first)).toEqual(bytes(1, 2));
    expect(store.get(second)).toEqual(bytes(3, 4));
    expect(store.metrics('first').evictions).toBe(0);
    expect(store.metrics('second').evictions).toBe(0);

    expect(store.put(replacement, bytes(5))).toBe(true);
    expect(store.bytesUsed).toBe(3);
    expect(store.get(first)).toBeUndefined();
    expect(store.get(second)).toEqual(bytes(3, 4));
    expect(store.get(replacement)).toEqual(bytes(5));
    expect(store.metrics('first').evictions).toBe(1);
    expect(store.metrics('second').evictions).toBe(0);
    expect(store.metrics('replacement').evictions).toBe(0);
  });
});
