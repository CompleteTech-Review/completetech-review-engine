export type ObservabilityService = 'api' | 'worker' | 'publisher';
export type ObservabilityConfiguration =
  | { readonly mode: 'disabled'; readonly service: ObservabilityService }
  | {
      readonly mode: 'otlp_http' | 'local_reference';
      readonly service: ObservabilityService;
      readonly collectorUrl: string;
    };

export class ObservabilityConfigurationError extends Error {
  constructor() {
    super('Observability configuration is invalid');
    this.name = 'ObservabilityConfigurationError';
  }
}

/** Standard exporters merge ambient OTLP headers and eagerly read certificate files. */
export function rejectAmbientOtlpConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): void {
  if (
    Object.keys(env).some((key) => key.startsWith('OTEL_EXPORTER_OTLP') && env[key] !== undefined)
  )
    throw new ObservabilityConfigurationError();
}

/** Operator configuration only. No implicit OTEL_* endpoints, headers or resource detectors. */
export function parseObservabilityConfiguration(
  service: ObservabilityService,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ObservabilityConfiguration {
  if (!['api', 'worker', 'publisher'].includes(service))
    throw new ObservabilityConfigurationError();
  const mode = env['CTR_OBSERVABILITY_MODE'] ?? 'disabled';
  const collectorUrl = env['CTR_OBSERVABILITY_COLLECTOR_URL'];
  if (mode === 'disabled') {
    if (collectorUrl !== undefined) throw new ObservabilityConfigurationError();
    return Object.freeze({ mode, service });
  }
  if (!['otlp_http', 'local_reference'].includes(mode) || collectorUrl === undefined)
    throw new ObservabilityConfigurationError();
  rejectAmbientOtlpConfiguration(env);
  try {
    if (
      collectorUrl.length > 2048 ||
      [...collectorUrl].some(
        (character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127,
      )
    )
      throw new Error();
    const url = new URL(collectorUrl);
    if (url.username || url.password || url.search || url.hash) throw new Error();
    if (mode === 'otlp_http' && url.protocol !== 'https:') throw new Error();
    if (
      mode === 'local_reference' &&
      (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname))
    )
      throw new Error();
    // A collector base path is allowed; signal suffixes are appended without credentials/query.
    url.pathname = url.pathname.replace(/\/+$/, '');
    return Object.freeze({
      mode: mode as 'otlp_http' | 'local_reference',
      service,
      collectorUrl: url.href.replace(/\/$/, ''),
    });
  } catch {
    throw new ObservabilityConfigurationError();
  }
}
