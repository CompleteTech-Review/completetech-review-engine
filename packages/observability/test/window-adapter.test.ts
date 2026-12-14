import { describe, expect, it } from 'vitest';
import { summarizeHttpWindow, type HttpWindowPoint } from '../src/index.js';
const point: HttpWindowPoint = {
  route: 'webhook_review',
  method: 'POST',
  outcome: 'ok',
  status: '2xx',
  requests: 4,
  durationCount: 4,
  bucket8: 3,
};
describe('offline HTTP window adapter', () => {
  it('summarizes known categories and ignores excluded routes and 4xx', () => {
    expect(
      summarizeHttpWindow([
        point,
        { ...point, status: '5xx', outcome: 'error', requests: 1, durationCount: 1, bucket8: 1 },
        { ...point, status: '4xx' },
        { ...point, route: 'health' },
      ]),
    ).toEqual({
      status: 'available',
      processAvailability: 0.8,
      acknowledgementWithin8Seconds: 0.75,
    });
    expect(summarizeHttpWindow([])).toEqual({
      status: 'available',
      processAvailability: null,
      acknowledgementWithin8Seconds: null,
    });
  });
  it.each([
    { status: '1xx' },
    { status: '3xx' },
    { outcome: 'error' },
  ] as Partial<HttpWindowPoint>[])('withholds undefined category %#', (change) => {
    expect(summarizeHttpWindow([{ ...point, ...change }])).toEqual({
      status: 'unavailable',
      reason: 'undefined-category',
    });
  });
  it('rejects malformed and duplicate points and withholds incomplete durations', () => {
    expect(() => summarizeHttpWindow([{ ...point, bucket8: 5 }])).toThrow();
    expect(() => summarizeHttpWindow([point, point])).toThrow();
    expect(summarizeHttpWindow([{ ...point, durationCount: 3, bucket8: 2 }]).status).toBe(
      'unavailable',
    );
  });
});
