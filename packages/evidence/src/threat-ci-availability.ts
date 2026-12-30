import { NormalizationError } from './sarif.js';
import type { AlertIngestionResult, AlertScope } from './head-scanning-alerts.js';

export type ThreatCiAvailability = 'confirmed_absence' | 'available' | 'unknown';

export interface ThreatCiAvailabilityProjection {
  readonly availability: ThreatCiAvailability;
  readonly card: string;
  readonly summary: string;
}

const recognizedTools = new Set(['codeql', 'owasp-zap']);

function validScope(scope: AlertScope): boolean {
  return (
    !!scope &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    /^[a-f0-9]{40}$/u.test(scope.headSha)
  );
}

function projection(availability: ThreatCiAvailability): ThreatCiAvailabilityProjection {
  const message =
    availability === 'confirmed_absence'
      ? 'No ThreatSentinel CI observations are available.'
      : availability === 'available'
        ? 'ThreatSentinel CI observations are available.'
        : 'ThreatSentinel CI observation availability is unknown.';
  return Object.freeze({ availability, card: message, summary: message });
}

/**
 * Projects an already authorized head-alert ingestion result into fixed
 * availability text. It does not authenticate, fetch, correlate or promote evidence.
 */
export function projectThreatCiAvailability(
  scope: AlertScope,
  snapshot: AlertIngestionResult,
): ThreatCiAvailabilityProjection {
  if (!validScope(scope) || !snapshot) throw new NormalizationError('invalid_input');
  if (snapshot.status !== 'complete') return projection('unknown');

  if (!validScope(snapshot.scope)) throw new NormalizationError('invalid_provenance');
  if (
    snapshot.scope.installationId !== scope.installationId ||
    snapshot.scope.repositoryId !== scope.repositoryId ||
    snapshot.scope.headSha !== scope.headSha
  )
    throw new NormalizationError('invalid_provenance');
  if (!Array.isArray(snapshot.alerts) || snapshot.alerts.length > 2000)
    throw new NormalizationError('invalid_input');

  let matching = false;
  for (const alert of snapshot.alerts) {
    if (
      !alert ||
      !alert.identity ||
      alert.identity.installationId !== scope.installationId ||
      alert.identity.repositoryId !== scope.repositoryId ||
      !Number.isSafeInteger(alert.identity.alertNumber) ||
      alert.identity.alertNumber < 1 ||
      typeof alert.identity.toolId !== 'string' ||
      !alert.evidence ||
      alert.evidence.evidenceLevel !== 'static_tool' ||
      alert.evidence.source !== 'static_tool'
    )
      throw new NormalizationError('invalid_provenance');
    if (recognizedTools.has(alert.identity.toolId)) matching = true;
  }

  return projection(matching ? 'available' : 'confirmed_absence');
}
