import { describe, expect, it } from 'vitest';
import { summarizeWindowCounts } from '../src/index.js';

const counts = {
  successful: 8,
  serverErrors: 1,
  disconnects: 1,
  acknowledgedWithin8Seconds: 6,
  acceptedAcknowledgements: 8,
};
describe('offline window counts', () => {
  it('summarizes eligible counts with failures included', () => {
    expect(summarizeWindowCounts(counts)).toEqual({
      processAvailability: 0.8,
      acknowledgementWithin8Seconds: 0.75,
    });
  });
  it('returns unknown for empty denominators', () => {
    expect(
      summarizeWindowCounts({
        successful: 0,
        serverErrors: 0,
        disconnects: 0,
        acknowledgedWithin8Seconds: 0,
        acceptedAcknowledgements: 0,
      }),
    ).toEqual({ processAvailability: null, acknowledgementWithin8Seconds: null });
  });
  it('rejects invalid and inconsistent counts', () => {
    expect(() => summarizeWindowCounts({ ...counts, serverErrors: -1 })).toThrow();
    expect(() => summarizeWindowCounts({ ...counts, disconnects: 0.5 })).toThrow();
    expect(() => summarizeWindowCounts({ ...counts, acknowledgedWithin8Seconds: 9 })).toThrow();
    expect(() =>
      summarizeWindowCounts({ ...counts, successful: Number.MAX_SAFE_INTEGER }),
    ).toThrow();
  });
});
