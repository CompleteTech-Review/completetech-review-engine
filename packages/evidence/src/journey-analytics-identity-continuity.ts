/** Offline check for correlation value continuity between journey start and completion events. */
export const JOURNEY_ANALYTICS_IDENTITY_CONTINUITY_VERSION = '1.0.0';

export interface JourneyAnalyticsEventLocation {
  readonly path: string;
  readonly line: number;
}

export interface JourneyAnalyticsPropertyValue {
  readonly property: string;
  readonly valueIdentity?: string | null;
}

export interface JourneyAnalyticsEventOccurrence {
  readonly sequence: number;
  readonly flowId: string;
  readonly attemptId: string;
  readonly event: string;
  readonly location: JourneyAnalyticsEventLocation;
  readonly properties: readonly JourneyAnalyticsPropertyValue[];
}

export interface JourneyAnalyticsCorrelationRule {
  readonly flowId: string;
  readonly startEvent: string;
  readonly completionEvent: string;
  readonly properties: readonly string[];
}

export interface JourneyAnalyticsIdentityContinuityInput {
  readonly complete: boolean;
  readonly rules: readonly JourneyAnalyticsCorrelationRule[];
  readonly events: readonly JourneyAnalyticsEventOccurrence[];
}

export type JourneyAnalyticsIdentityContinuityDiagnostic =
  | {
      readonly code: 'correlation-mismatch';
      readonly flowId: string;
      readonly attemptId: string;
      readonly startEvent: string;
      readonly completionEvent: string;
      readonly property: string;
      readonly startLocation: JourneyAnalyticsEventLocation;
      readonly completionLocation: JourneyAnalyticsEventLocation;
      readonly startSequence: number;
      readonly completionSequence: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'missing-correlation-value';
      readonly flowId: string;
      readonly attemptId: string;
      readonly startEvent: string;
      readonly completionEvent: string;
      readonly property: string;
      readonly missingOn: 'start' | 'completion' | 'both';
      readonly startLocation: JourneyAnalyticsEventLocation;
      readonly completionLocation: JourneyAnalyticsEventLocation;
      readonly startSequence: number;
      readonly completionSequence: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-trace' | 'duplicate-sequence-position';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'ambiguous-duplicate-start';
      readonly flowId: string;
      readonly attemptId: string;
      readonly startEvent: string;
      readonly completionEvent: string;
      readonly startLocations: readonly JourneyAnalyticsEventLocation[];
      readonly completionLocation?: JourneyAnalyticsEventLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'ambiguous-duplicate-completion';
      readonly flowId: string;
      readonly attemptId: string;
      readonly startEvent: string;
      readonly completionEvent: string;
      readonly startLocation?: JourneyAnalyticsEventLocation;
      readonly completionLocations: readonly JourneyAnalyticsEventLocation[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'missing-start';
      readonly flowId: string;
      readonly attemptId: string;
      readonly startEvent: string;
      readonly completionEvent: string;
      readonly completionLocation: JourneyAnalyticsEventLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'missing-completion';
      readonly flowId: string;
      readonly attemptId: string;
      readonly startEvent: string;
      readonly completionEvent: string;
      readonly startLocation: JourneyAnalyticsEventLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'completion-before-start';
      readonly flowId: string;
      readonly attemptId: string;
      readonly startEvent: string;
      readonly completionEvent: string;
      readonly startLocation: JourneyAnalyticsEventLocation;
      readonly completionLocation: JourneyAnalyticsEventLocation;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyAnalyticsIdentityContinuityResult {
  readonly validatorVersion: typeof JOURNEY_ANALYTICS_IDENTITY_CONTINUITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyAnalyticsIdentityContinuityDiagnostic[];
}

const MAX_RULES = 256;
const MAX_PROPERTIES_PER_RULE = 64;
const MAX_EVENTS = 5_000;
const MAX_PROPERTIES_PER_EVENT = 128;
const MAX_SEQUENCE = 1_000_000;
const MAX_LINE = 1_000_000;
const MAX_PATH_LENGTH = 512;
const MAX_LABEL_LENGTH = 128;
const MAX_VALUE_IDENTITY_LENGTH = 256;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareLocations(
  a: JourneyAnalyticsEventLocation,
  b: JourneyAnalyticsEventLocation,
): number {
  return compareStrings(a.path, b.path) || a.line - b.line;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function validateLabel(value: unknown, errorMessage: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    value.trim() !== value ||
    hasControlChar(value)
  ) {
    throw new Error(errorMessage);
  }
  return value;
}

function validateLocation(value: unknown): JourneyAnalyticsEventLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid location');
  }
  const candidate = value as Record<string, unknown>;
  const path = candidate.path;
  if (
    typeof path !== 'string' ||
    path.length === 0 ||
    path.length > MAX_PATH_LENGTH ||
    path.trim() !== path ||
    path.startsWith('/') ||
    path.includes('\\') ||
    DRIVE_PREFIX.test(path) ||
    hasControlChar(path)
  ) {
    throw new Error('invalid location path');
  }
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('invalid location path');
  }
  const line = candidate.line;
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1 || line > MAX_LINE) {
    throw new Error('invalid location line');
  }
  return { path, line };
}

function validateValueIdentity(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_VALUE_IDENTITY_LENGTH ||
    value.trim().length === 0 ||
    hasControlChar(value)
  ) {
    throw new Error('invalid correlation value identity');
  }
  return value;
}

interface NormalizedRule {
  readonly flowId: string;
  readonly startEvent: string;
  readonly completionEvent: string;
  readonly properties: readonly string[];
}

interface NormalizedEvent {
  readonly sequence: number;
  readonly flowId: string;
  readonly attemptId: string;
  readonly event: string;
  readonly location: JourneyAnalyticsEventLocation;
  readonly values: ReadonlyMap<string, string | undefined>;
}

function ruleKey(flowId: string, startEvent: string, completionEvent: string): string {
  return JSON.stringify([flowId, startEvent, completionEvent]);
}

function attemptKey(flowId: string, attemptId: string): string {
  return JSON.stringify([flowId, attemptId]);
}

function normalizeRules(rules: unknown): readonly NormalizedRule[] {
  if (!Array.isArray(rules) || rules.length > MAX_RULES) {
    throw new Error('invalid correlation rules');
  }
  const seenRules = new Set<string>();
  const normalized: NormalizedRule[] = [];
  for (const raw of rules) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid correlation rule');
    }
    const rule = raw as Record<string, unknown>;
    const flowId = validateLabel(rule.flowId, 'invalid rule flowId');
    const startEvent = validateLabel(rule.startEvent, 'invalid rule startEvent');
    const completionEvent = validateLabel(rule.completionEvent, 'invalid rule completionEvent');
    if (startEvent === completionEvent) {
      throw new Error('start and completion events must differ');
    }
    const key = ruleKey(flowId, startEvent, completionEvent);
    if (seenRules.has(key)) {
      throw new Error('duplicate correlation rule');
    }
    seenRules.add(key);

    if (
      !Array.isArray(rule.properties) ||
      rule.properties.length === 0 ||
      rule.properties.length > MAX_PROPERTIES_PER_RULE
    ) {
      throw new Error('invalid correlation rule properties');
    }
    const seenProperties = new Set<string>();
    const properties: string[] = [];
    for (const rawProp of rule.properties) {
      const prop = validateLabel(rawProp, 'invalid correlation property name');
      if (seenProperties.has(prop)) {
        throw new Error('duplicate correlation rule property');
      }
      seenProperties.add(prop);
      properties.push(prop);
    }
    properties.sort(compareStrings);
    normalized.push({ flowId, startEvent, completionEvent, properties });
  }
  normalized.sort((a, b) =>
    compareStrings(
      ruleKey(a.flowId, a.startEvent, a.completionEvent),
      ruleKey(b.flowId, b.startEvent, b.completionEvent),
    ),
  );
  return normalized;
}

function normalizeEvents(events: unknown): {
  readonly events: readonly NormalizedEvent[];
  readonly duplicateSequence: boolean;
} {
  if (!Array.isArray(events) || events.length > MAX_EVENTS) {
    throw new Error('invalid event trace');
  }
  const seenSequences = new Set<number>();
  let duplicateSequence = false;
  const normalized: NormalizedEvent[] = [];

  for (const raw of events) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid event occurrence');
    }
    const entry = raw as Record<string, unknown>;
    const sequence = entry.sequence;
    if (
      typeof sequence !== 'number' ||
      !Number.isSafeInteger(sequence) ||
      sequence < 1 ||
      sequence > MAX_SEQUENCE
    ) {
      throw new Error('invalid event sequence');
    }
    if (seenSequences.has(sequence)) {
      duplicateSequence = true;
    }
    seenSequences.add(sequence);

    const flowId = validateLabel(entry.flowId, 'invalid event flowId');
    const attemptId = validateLabel(entry.attemptId, 'invalid event attemptId');
    const event = validateLabel(entry.event, 'invalid event name');
    const location = validateLocation(entry.location);

    if (!Array.isArray(entry.properties) || entry.properties.length > MAX_PROPERTIES_PER_EVENT) {
      throw new Error('invalid event properties');
    }
    const values = new Map<string, string | undefined>();
    for (const rawProperty of entry.properties) {
      if (!rawProperty || typeof rawProperty !== 'object' || Array.isArray(rawProperty)) {
        throw new Error('invalid event property');
      }
      const propEntry = rawProperty as Record<string, unknown>;
      const property = validateLabel(propEntry.property, 'invalid event property name');
      if (values.has(property)) {
        throw new Error('duplicate event property');
      }
      values.set(property, validateValueIdentity(propEntry.valueIdentity));
    }

    normalized.push({ sequence, flowId, attemptId, event, location, values });
  }

  normalized.sort((a, b) => a.sequence - b.sequence || compareLocations(a.location, b.location));
  return { events: normalized, duplicateSequence };
}

/**
 * Checks whether journey completion events still carry the same opaque correlation
 * value identity as their matching start event within the same flow and attempt.
 *
 * Diagnostics never include value tokens or raw analytics payloads.
 */
export function checkJourneyAnalyticsIdentityContinuity(
  input: JourneyAnalyticsIdentityContinuityInput,
): JourneyAnalyticsIdentityContinuityResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  if (typeof input.complete !== 'boolean') {
    throw new Error('invalid trace completeness flag');
  }

  const rules = normalizeRules(input.rules);
  const { events, duplicateSequence } = normalizeEvents(input.events);

  const base = {
    validatorVersion:
      JOURNEY_ANALYTICS_IDENTITY_CONTINUITY_VERSION as typeof JOURNEY_ANALYTICS_IDENTITY_CONTINUITY_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };

  if (!input.complete) {
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [
        { code: 'inconclusive', reason: 'incomplete-trace', evidenceLevel: 'model_inferred' },
      ],
    };
  }

  if (duplicateSequence) {
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'duplicate-sequence-position',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  }

  const byAttempt = new Map<string, NormalizedEvent[]>();
  for (const event of events) {
    const key = attemptKey(event.flowId, event.attemptId);
    const bucket = byAttempt.get(key);
    if (bucket) bucket.push(event);
    else byAttempt.set(key, [event]);
  }

  const diagnostics: JourneyAnalyticsIdentityContinuityDiagnostic[] = [];
  let inconclusive = false;

  const sortedAttemptKeys = [...byAttempt.keys()].sort(compareStrings);
  for (const key of sortedAttemptKeys) {
    const attemptEvents = byAttempt.get(key)!;
    const { flowId, attemptId } = attemptEvents[0]!;

    for (const rule of rules) {
      if (rule.flowId !== flowId) continue;

      const starts = attemptEvents.filter((event) => event.event === rule.startEvent);
      const completions = attemptEvents.filter((event) => event.event === rule.completionEvent);
      if (starts.length === 0 && completions.length === 0) continue;

      const baseContext = {
        flowId,
        attemptId,
        startEvent: rule.startEvent,
        completionEvent: rule.completionEvent,
        evidenceLevel: 'model_inferred' as const,
      };

      if (starts.length > 1) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'ambiguous-duplicate-start',
          ...baseContext,
          startLocations: starts.map((s) => s.location).sort(compareLocations),
          ...(completions.length === 1 ? { completionLocation: completions[0]!.location } : {}),
        });
        continue;
      }

      if (completions.length > 1) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'ambiguous-duplicate-completion',
          ...baseContext,
          ...(starts.length === 1 ? { startLocation: starts[0]!.location } : {}),
          completionLocations: completions.map((c) => c.location).sort(compareLocations),
        });
        continue;
      }

      if (starts.length === 0) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'missing-start',
          ...baseContext,
          completionLocation: completions[0]!.location,
        });
        continue;
      }

      if (completions.length === 0) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'missing-completion',
          ...baseContext,
          startLocation: starts[0]!.location,
        });
        continue;
      }

      const start = starts[0]!;
      const completion = completions[0]!;

      if (start.sequence > completion.sequence) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'completion-before-start',
          ...baseContext,
          startLocation: start.location,
          completionLocation: completion.location,
        });
        continue;
      }

      for (const property of rule.properties) {
        const startValue = start.values.get(property);
        const completionValue = completion.values.get(property);

        if (startValue === undefined || completionValue === undefined) {
          const missingOn =
            startValue === undefined && completionValue === undefined
              ? 'both'
              : startValue === undefined
                ? 'start'
                : 'completion';
          diagnostics.push({
            code: 'missing-correlation-value',
            ...baseContext,
            property,
            missingOn,
            startLocation: start.location,
            completionLocation: completion.location,
            startSequence: start.sequence,
            completionSequence: completion.sequence,
          });
          continue;
        }

        if (startValue !== completionValue) {
          diagnostics.push({
            code: 'correlation-mismatch',
            ...baseContext,
            property,
            startLocation: start.location,
            completionLocation: completion.location,
            startSequence: start.sequence,
            completionSequence: completion.sequence,
          });
        }
      }
    }
  }

  return {
    ...base,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
