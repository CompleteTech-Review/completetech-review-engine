import { describe, expect, it } from 'vitest';
import type { Attributes, Meter, Span, Tracer } from '@opentelemetry/api';
import { createRuntimeMeasurements } from '../src/measurements.js';

function recorder() {
  const events: { name: string; value: number; attributes: Attributes }[] = [];
  const spans: { name: string; attributes: Attributes; ended: boolean }[] = [];
  const instrument = (name: string) => ({
    add: (value: number, attributes: Attributes = {}) => events.push({ name, value, attributes }),
    record: (value: number, attributes: Attributes = {}) =>
      events.push({ name, value, attributes }),
  });
  const meter = { createCounter: instrument, createHistogram: instrument } as unknown as Meter;
  const tracer = {
    startSpan(name: string, options?: { attributes: Attributes }) {
      const span = { name, attributes: { ...options?.attributes }, ended: false };
      spans.push(span);
      return {
        setAttributes: (values: Attributes) => Object.assign(span.attributes, values),
        setAttribute: (key: string, value: string) => {
          span.attributes[key] = value;
        },
        setStatus: () => undefined,
        end: () => {
          span.ended = true;
        },
      } as unknown as Span;
    },
  } as unknown as Tracer;
  const health = { invalidMeasurements: 0 };
  let time = 0;
  const measurements = createRuntimeMeasurements(meter, tracer, health, () => time);
  return {
    measurements,
    events,
    spans,
    health,
    setTime: (value: number) => {
      time = value;
    },
  };
}

describe('runtime measurements', () => {
  it('counts one completion using monotonic duration and only bounded categories', () => {
    const r = recorder();
    const started = r.measurements.beginHttp('webhook_review', 'POST');
    r.setTime(275);
    started.finish(202);
    started.finish(500);
    expect(r.events).toEqual([
      {
        name: 'ctr.runtime.http.requests',
        value: 1,
        attributes: { route: 'webhook_review', method: 'POST', status_class: '2xx', outcome: 'ok' },
      },
      {
        name: 'ctr.runtime.http.duration',
        value: 0.275,
        attributes: { route: 'webhook_review', method: 'POST', status_class: '2xx', outcome: 'ok' },
      },
    ]);
    expect(r.spans[0]?.ended).toBe(true);
  });
  it('normalizes untrusted labels and treats disconnect as a counted failure', () => {
    const r = recorder();
    const request = r.measurements.beginHttp('secret_query' as 'other', 'TOKEN_canary');
    r.setTime(5);
    request.finish(undefined, 'aborted');
    expect(r.events[0]?.attributes).toEqual({
      route: 'other',
      method: 'OTHER',
      status_class: 'none',
      outcome: 'aborted',
    });
    expect(JSON.stringify(r.events)).not.toContain('canary');
    expect(JSON.stringify(r.events)).not.toContain('secret_query');
  });
  it('keeps execution completion distinct from a PR review publication', () => {
    const r = recorder();
    const execution = r.measurements.beginExecution();
    r.setTime(1000);
    execution.finish('completed');
    execution.finish('failed');
    expect(r.events.filter((event) => event.name === 'ctr.runtime.execution.total')).toHaveLength(
      1,
    );
    expect(
      r.events.some(
        (event) => event.name.includes('publication') || event.name.includes('first_review'),
      ),
    ).toBe(false);
  });
  it('counts a request with an invalid clock without reporting a made-up latency', () => {
    const r = recorder();
    const started = r.measurements.beginHttp('other', 'GET');
    r.setTime(-1);
    started.finish(500);
    expect(r.events.some((event) => event.name === 'ctr.runtime.http.requests')).toBe(true);
    expect(r.events.some((event) => event.name === 'ctr.runtime.http.duration')).toBe(false);
    expect(r.health.invalidMeasurements).toBe(1);
  });
  it('does not throw from completion when SDK operations fail', () => {
    const health = { invalidMeasurements: 0 };
    const failure = () => {
      throw new Error('body_canary');
    };
    const meter = {
      createCounter: () => ({ add: failure }),
      createHistogram: () => ({ record: failure }),
    } as unknown as Meter;
    const tracer = { startSpan: failure } as unknown as Tracer;
    const r = createRuntimeMeasurements(meter, tracer, health, () => 1);
    expect(() => r.beginHttp('other', 'GET').finish(200)).not.toThrow();
    expect(() => r.beginExecution().finish('completed')).not.toThrow();
    expect(health.invalidMeasurements).toBeGreaterThan(0);
  });
});
