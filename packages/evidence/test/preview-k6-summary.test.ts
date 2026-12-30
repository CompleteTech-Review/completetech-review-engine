import { describe, expect, it } from 'vitest';
import { normalizePreviewK6Summary } from '../src/preview-k6-summary.js';

const head = 'a'.repeat(40);
const preview = { installationId: 11, repositoryId: 22, headSha: head };
const mapping = (
  sourceThreshold: string,
  thresholdId = sourceThreshold,
  scenarioId = 'checkout',
) => ({
  sourceMetric: 'http_req_duration',
  sourceThreshold,
  scenarioId,
  metricId: 'latency',
  thresholdId,
});
const summary = (thresholds: Record<string, unknown>) => ({
  metrics: { http_req_duration: { thresholds } },
});
const normalize = (overrides: Record<string, unknown> = {}) =>
  normalizePreviewK6Summary({
    summary: summary({ 'p(95)<300': { ok: false }, 'p(99)<500': { ok: true } }),
    preview,
    reviewedHeadSha: head,
    runCompleted: true,
    mappings: [mapping('p(95)<300', 'p95'), mapping('p(99)<500', 'p99')],
    ...overrides,
  } as Parameters<typeof normalizePreviewK6Summary>[0]);

describe('preview k6 summary normalization', () => {
  it('keeps explicit mixed boolean outcomes for mapped thresholds on one metric', () => {
    expect(normalize().results).toEqual([
      { scenarioId: 'checkout', metricId: 'latency', thresholdId: 'p95', status: 'failed' },
      { scenarioId: 'checkout', metricId: 'latency', thresholdId: 'p99', status: 'passed' },
    ]);
  });

  it('retains separate scenario identities for thresholds that share a metric', () => {
    const result = normalize({
      summary: summary({ 'p(95)<300': { ok: false }, 'p(99)<500': { ok: false } }),
      mappings: [mapping('p(95)<300', 'p95', 'checkout'), mapping('p(99)<500', 'p99', 'search')],
    });
    expect(result.results.map((item) => item.scenarioId)).toEqual(['checkout', 'search']);
  });

  it('distinguishes missing and ambiguous mappings from passes', () => {
    const result = normalize({
      summary: summary({ 'p(95)<300': { ok: true }, 'p(99)<500': { ok: true } }),
      mappings: [mapping('p(95)<300'), mapping('p(99)<500'), mapping('p(99)<500', 'other')],
    });
    expect(result.results).toEqual([
      { status: 'passed', scenarioId: 'checkout', metricId: 'latency', thresholdId: 'p(95)<300' },
      { status: 'ambiguous' },
    ]);
    expect(normalize({ mappings: [] }).results).toEqual([
      { status: 'unmapped' },
      { status: 'unmapped' },
    ]);
  });

  it('marks mapped results interrupted when trusted run completion is false', () => {
    expect(normalize({ runCompleted: false }).results.map((item) => item.status)).toEqual([
      'interrupted',
      'interrupted',
    ]);
  });

  it('rejects malformed summaries, missing targets and stale reviewed heads', () => {
    expect(() => normalize({ preview: undefined })).toThrow();
    expect(() =>
      normalize({ summary: { metrics: { requests: { thresholds: { ok: true } } } } }),
    ).toThrow();
    expect(() => normalize({ summary: summary({ broken: { ok: 'false' } }) })).toThrow();
    expect(() => normalize({ reviewedHeadSha: 'b'.repeat(40) })).toThrow(
      'does not match reviewed head',
    );
    expect(() => normalize({ preview: { ...preview, repositoryId: 0 } })).toThrow();
  });

  it('returns opaque mapped identities only, with no endpoint or workload details', () => {
    const result = normalize({
      summary: {
        endpoint: 'https://private.example',
        workload: { users: 8000 },
        metrics: { http_req_duration: { thresholds: { 'p(95)<300': { ok: false } } } },
      },
      mappings: [mapping('p(95)<300', 'opaque-threshold')],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('private.example');
    expect(serialized).not.toContain('8000');
    expect(serialized).not.toContain('http_req_duration');
    expect(serialized).not.toContain('p(95)<300');
    expect(result.results[0]).toEqual({
      scenarioId: 'checkout',
      metricId: 'latency',
      thresholdId: 'opaque-threshold',
      status: 'failed',
    });
  });
});
