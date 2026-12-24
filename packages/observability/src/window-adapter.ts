import { summarizeWindowCounts } from './window-counts.js';

/** Sanitized delta points from one caller-validated complete window. Histogram
 * bucket8 is the inclusive cumulative count at 8 seconds within this delta. */
export interface HttpWindowPoint {
  route: 'webhook_review' | 'webhook_planner' | 'health' | 'readiness' | 'other';
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'OTHER';
  outcome: 'ok' | 'error' | 'aborted';
  status: '1xx' | '2xx' | '3xx' | '4xx' | '5xx' | 'none';
  requests: number;
  durationCount: number;
  bucket8: number;
}

export type WindowSummary =
  | { status: 'unavailable'; reason: 'undefined-category' | 'incomplete-duration' }
  | {
      status: 'available';
      processAvailability: number | null;
      acknowledgementWithin8Seconds: number | null;
    };

/** No collection, completeness proof, reset handling, or first-review measurement. */
export function summarizeHttpWindow(points: readonly HttpWindowPoint[]): WindowSummary {
  const routes = ['webhook_review', 'webhook_planner', 'health', 'readiness', 'other'];
  const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'OTHER'];
  const outcomes = ['ok', 'error', 'aborted'];
  const statuses = ['1xx', '2xx', '3xx', '4xx', '5xx', 'none'];
  const seen = new Set<string>();
  let successful = 0,
    serverErrors = 0,
    disconnects = 0,
    acceptedAcknowledgements = 0,
    acknowledgedWithin8Seconds = 0;
  let undefinedCategory = false;
  let incompleteDuration = false;
  for (const p of points) {
    if (
      !routes.includes(p.route) ||
      !methods.includes(p.method) ||
      !outcomes.includes(p.outcome) ||
      !statuses.includes(p.status) ||
      ![p.requests, p.durationCount, p.bucket8].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      p.bucket8 > p.durationCount ||
      p.durationCount > p.requests
    )
      throw new RangeError('Invalid point');
    const key = JSON.stringify([p.route, p.method, p.outcome, p.status]);
    if (seen.has(key)) throw new RangeError('Duplicate point');
    seen.add(key);
    if (
      p.method !== 'POST' ||
      !['webhook_review', 'webhook_planner'].includes(p.route) ||
      p.status === '4xx'
    )
      continue;
    if (p.status === '2xx' && p.outcome === 'ok') {
      successful += p.requests;
      acceptedAcknowledgements += p.durationCount;
      acknowledgedWithin8Seconds += p.bucket8;
      // Missing durations cannot establish a complete accepted histogram cohort.
      if (p.durationCount !== p.requests) incompleteDuration = true;
    } else if (p.status === '5xx') serverErrors += p.requests;
    else if (p.status === 'none') disconnects += p.requests;
    else if (p.requests > 0) undefinedCategory = true;
  }
  const result = summarizeWindowCounts({
    successful,
    serverErrors,
    disconnects,
    acceptedAcknowledgements,
    acknowledgedWithin8Seconds,
  });
  if (undefinedCategory) return { status: 'unavailable', reason: 'undefined-category' };
  if (incompleteDuration) return { status: 'unavailable', reason: 'incomplete-duration' };
  return { status: 'available', ...result };
}
