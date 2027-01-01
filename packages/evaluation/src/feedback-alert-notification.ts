import type { AcceptanceDropCandidate } from './acceptance-drop.js';
import type { FeedbackAlertResult } from './feedback-alerts.js';

const MAX_REFERENCES = 20;
const MAX_CANDIDATES = 100;
const MAX_AUTHORIZED_REFERENCES = 10_000;
const OPAQUE_REFERENCE_ID = /^[A-Za-z0-9._:-]{1,200}$/;

/** Caller-authorized opaque reference, scoped to one exact alert observation. */
export interface AuthorizedFeedbackFindingReference {
  readonly tenantId: string;
  readonly agentId: string;
  readonly preset: string;
  readonly provider: string;
  readonly model: string;
  readonly modelRevision: string;
  readonly observation: string;
  readonly findingId: string;
  /** Opaque internal reference ID, never a URL or feedback text. */
  readonly referenceId: string;
}

export interface FeedbackAlertNotificationRequest {
  readonly result: FeedbackAlertResult;
  readonly authorizedReferences: readonly AuthorizedFeedbackFindingReference[];
}

function referenceKey(
  tenantId: string,
  candidate: AcceptanceDropCandidate,
  observation: string,
  findingId: string,
): string {
  const point = candidate.current;
  return JSON.stringify([
    tenantId,
    point.agentId,
    point.preset,
    point.provider,
    point.model,
    point.modelRevision,
    observation,
    findingId,
  ]);
}

function exactKey(reference: AuthorizedFeedbackFindingReference): string {
  return JSON.stringify([
    reference.tenantId,
    reference.agentId,
    reference.preset,
    reference.provider,
    reference.model,
    reference.modelRevision,
    reference.observation,
    reference.findingId,
  ]);
}

function count(point: AcceptanceDropCandidate['current']): string {
  return `accepted ${point.accepted}, rejected ${point.rejected}, undetermined ${point.undetermined}, total ${point.findings}`;
}

function precision(value: number | null): string {
  return value === null ? 'unavailable' : `${(value * 100).toFixed(2)}%`;
}

/**
 * Format detector output against only exact caller-authorized finding references.
 * Output is deterministic, bounded, and contains no URLs or feedback content.
 */
export function formatFeedbackAcceptanceDropNotification(
  request: FeedbackAlertNotificationRequest,
): string {
  if (
    request === null ||
    typeof request !== 'object' ||
    request.result === null ||
    typeof request.result !== 'object' ||
    !Array.isArray(request.result.candidates) ||
    request.result.candidates.length > MAX_CANDIDATES ||
    !Array.isArray(request.authorizedReferences) ||
    request.authorizedReferences.length > MAX_AUTHORIZED_REFERENCES
  ) {
    throw new TypeError('Invalid feedback alert notification request');
  }

  const references = new Map<string, string[]>();
  for (const ref of request.authorizedReferences) {
    if (
      ref === null ||
      typeof ref !== 'object' ||
      typeof ref.referenceId !== 'string' ||
      !OPAQUE_REFERENCE_ID.test(ref.referenceId)
    ) {
      throw new TypeError('Invalid authorized finding reference');
    }
    const key = exactKey(ref);
    const found = references.get(key) ?? [];
    found.push(ref.referenceId);
    references.set(key, found);
  }

  const lines: string[] = [];
  for (const candidate of request.result.candidates) {
    const point = candidate.current;
    const previous = candidate.previous;
    lines.push(
      `Acceptance drop: agent ${JSON.stringify(point.agentId)}; preset ${JSON.stringify(point.preset)}; provider ${JSON.stringify(point.provider)}; model ${JSON.stringify(point.model)}; revision ${JSON.stringify(point.modelRevision)}.`,
      `Observations: ${previous.asOf} (${count(previous)}; precision ${precision(previous.precision)}) -> ${point.asOf} (${count(point)}; precision ${precision(point.precision)}).`,
      `Precision change: -${(candidate.drop * 100).toFixed(2)} percentage points.`,
    );

    const resolved: string[] = [];
    const unavailable: string[] = [];
    for (const findingId of candidate.findingIds) {
      const matches = references.get(
        referenceKey(request.result.tenantId, candidate, point.asOf, findingId),
      );
      if (matches?.length === 1) resolved.push(matches[0]!);
      else unavailable.push(findingId);
    }
    resolved.sort();
    unavailable.sort();
    const shown = resolved.slice(0, MAX_REFERENCES);
    const unavailableShown = unavailable.slice(0, MAX_REFERENCES);
    lines.push(
      `Affected finding references: ${shown.length ? shown.map((id) => JSON.stringify(id)).join(', ') : 'unavailable'}` +
        (resolved.length > MAX_REFERENCES
          ? `; ${resolved.length - MAX_REFERENCES} more omitted`
          : '') +
        (unavailable.length
          ? `; unavailable for finding IDs ${unavailableShown.map((id) => JSON.stringify(id)).join(', ')}` +
            (unavailable.length > MAX_REFERENCES
              ? ` and ${unavailable.length - MAX_REFERENCES} more`
              : '')
          : '') +
        '.',
    );
  }

  return lines.join('\n');
}
