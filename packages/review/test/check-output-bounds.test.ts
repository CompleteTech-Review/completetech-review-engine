import { describe, expect, it } from 'vitest';
import { batchCheckAnnotations, boundCheckOutputText } from '../src/check-output-bounds.js';

describe('offline check output bounds', () => {
  it('preserves text at the limit and marks omitted code points without splitting emoji', () => {
    const atLimit = 'a'.repeat(65_534) + '🌱';
    expect(boundCheckOutputText(atLimit)).toBe(atLimit);
    const bounded = boundCheckOutputText('🌱'.repeat(65_536));
    expect(Array.from(bounded)).toHaveLength(65_535);
    expect(bounded).toBe('🌱'.repeat(65_521) + '\n… [truncated]');
  });

  it.each([0, 49, 50, 51, 100, 101])('partitions %i items in order', (count) => {
    const items = Array.from({ length: count }, (_, index) => ({ index }));
    const result = batchCheckAnnotations(items);
    expect(result.flat()).toEqual(items);
    expect(result.map((batch) => batch.length)).toEqual(
      Array.from({ length: Math.ceil(count / 50) }, (_, index) => Math.min(50, count - index * 50)),
    );
    expect(items).toHaveLength(count);
  });
});
