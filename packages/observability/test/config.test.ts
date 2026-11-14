import { describe, expect, it } from 'vitest';
import { parseObservabilityConfiguration } from '../src/config.js';

describe('explicit observability configuration', () => {
  it('defaults to disabled and ignores ambient OpenTelemetry configuration', () => {
    expect(
      parseObservabilityConfiguration('api', {
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://unrequested.invalid',
        OTEL_RESOURCE_ATTRIBUTES: 'source=body_canary',
        OTEL_EXPORTER_OTLP_HEADERS: 'authorization=token_canary',
      }),
    ).toEqual({ mode: 'disabled', service: 'api' });
  });
  it('allows only explicit HTTPS remote or numeric loopback HTTP reference endpoints', () => {
    expect(
      parseObservabilityConfiguration('worker', {
        CTR_OBSERVABILITY_MODE: 'otlp_http',
        CTR_OBSERVABILITY_COLLECTOR_URL: 'https://collector.invalid/base/',
      }),
    ).toEqual({
      mode: 'otlp_http',
      service: 'worker',
      collectorUrl: 'https://collector.invalid/base',
    });
    for (const endpoint of ['http://127.0.0.1:4318', 'http://[::1]:4318']) {
      expect(
        parseObservabilityConfiguration('api', {
          CTR_OBSERVABILITY_MODE: 'local_reference',
          CTR_OBSERVABILITY_COLLECTOR_URL: endpoint,
        }).mode,
      ).toBe('local_reference');
    }
  });
  it.each([
    'http://collector.invalid',
    'http://localhost:4318',
    'http://127.0.0.1.evil.invalid',
    'https://127.0.0.1',
    'file:///tmp/collector',
    'http://127.0.0.1/?secret=body_canary',
    'http://user:token_canary@127.0.0.1',
    'http://127.0.0.1/#fragment',
  ])('rejects unsafe local endpoint with fixed diagnostics: %s', (endpoint) => {
    try {
      parseObservabilityConfiguration('api', {
        CTR_OBSERVABILITY_MODE: 'local_reference',
        CTR_OBSERVABILITY_COLLECTOR_URL: endpoint,
      });
      expect.fail('accepted unsafe endpoint');
    } catch (error) {
      expect(error).toHaveProperty('message', 'Observability configuration is invalid');
      expect(String(error)).not.toContain('canary');
    }
  });
  it('rejects all ambient exporter settings before SDK fallback can read secrets or files', () => {
    for (const key of [
      'OTEL_EXPORTER_OTLP_ENDPOINT',
      'OTEL_EXPORTER_OTLP_HEADERS',
      'OTEL_EXPORTER_OTLP_TRACES_HEADERS',
      'OTEL_EXPORTER_OTLP_METRICS_CLIENT_KEY',
    ]) {
      expect(() =>
        parseObservabilityConfiguration('api', {
          CTR_OBSERVABILITY_MODE: 'otlp_http',
          CTR_OBSERVABILITY_COLLECTOR_URL: 'https://collector.invalid',
          [key]: 'private_canary',
        }),
      ).toThrow('Observability configuration is invalid');
    }
  });
  it('refuses incomplete and contradictory configuration', () => {
    for (const env of [
      { CTR_OBSERVABILITY_MODE: 'enabled' },
      {
        CTR_OBSERVABILITY_MODE: 'disabled',
        CTR_OBSERVABILITY_COLLECTOR_URL: 'https://collector.invalid',
      },
      { CTR_OBSERVABILITY_MODE: 'otlp_http' },
      { CTR_OBSERVABILITY_MODE: 'otlp_http', CTR_OBSERVABILITY_COLLECTOR_URL: 'http://127.0.0.1' },
    ])
      expect(() => parseObservabilityConfiguration('api', env)).toThrow(
        'Observability configuration is invalid',
      );
  });
});
