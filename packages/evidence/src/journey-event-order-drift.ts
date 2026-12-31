import { checkAnalyticsEventEmissions } from './analytics-event-emissions.js';

/** Offline comparison of caller-ordered analytics emissions on stable journey transitions. */
export const JOURNEY_EVENT_ORDER_DRIFT_VERSION = '1.0.0';

export interface JourneyOrderedEmission extends EmissionIdentity {
  readonly sequence: number;
}

export interface JourneyEventOrderTransition {
  readonly flowId: string;
  readonly stateId: string;
  readonly actionId: string;
  readonly complete: boolean;
  readonly emissions: readonly JourneyOrderedEmission[];
}

export interface JourneyEventOrderInventory {
  readonly complete: boolean;
  readonly transitions: readonly JourneyEventOrderTransition[];
}

export interface JourneyEventOrderDriftInput {
  readonly before: JourneyEventOrderInventory;
  readonly after: JourneyEventOrderInventory;
}

interface EmissionIdentity {
  readonly event: string;
  readonly path: string;
  readonly line: number;
}

export type JourneyEventOrderDriftDiagnostic =
  | {
      readonly code: 'order-changed';
      readonly flowId: string;
      readonly stateId: string;
      readonly actionId: string;
      readonly before: { readonly first: EmissionIdentity; readonly second: EmissionIdentity };
      readonly after: { readonly first: EmissionIdentity; readonly second: EmissionIdentity };
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason:
        | 'incomplete-inventory'
        | 'incomplete-trace'
        | 'duplicate-sequence-position'
        | 'ambiguous-repetition';
      readonly flowId?: string;
      readonly stateId?: string;
      readonly actionId?: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyEventOrderDriftResult {
  readonly validatorVersion: typeof JOURNEY_EVENT_ORDER_DRIFT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyEventOrderDriftDiagnostic[];
}

const MAX_TRANSITIONS = 5_000;
const MAX_EMISSIONS_PER_TRANSITION = 1_000;
const MAX_SEQUENCE = 1_000_000;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 128 ||
    value.trim() !== value ||
    [...value].some(
      (character) => character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f,
    )
  ) {
    throw new Error('invalid journey event order transition');
  }
  return value;
}

function transitionKey(flowId: string, stateId: string, actionId: string): string {
  return JSON.stringify([flowId, stateId, actionId]);
}

function emissionKey(emission: EmissionIdentity): string {
  return JSON.stringify([emission.event, emission.path, emission.line]);
}

interface NormalizedTransition {
  readonly flowId: string;
  readonly stateId: string;
  readonly actionId: string;
  readonly complete: boolean;
  readonly emissions: readonly (EmissionIdentity & { readonly sequence: number })[];
  readonly duplicateSequence: boolean;
  readonly duplicateIdentity: boolean;
}

function normalizeInventory(value: JourneyEventOrderInventory): Map<string, NormalizedTransition> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.transitions)
  ) {
    throw new Error('invalid journey event order inventory');
  }
  if (value.transitions.length > MAX_TRANSITIONS) throw new Error('invalid or oversized input');
  const result = new Map<string, NormalizedTransition>();
  for (const transition of value.transitions) {
    if (
      !transition ||
      typeof transition !== 'object' ||
      typeof transition.complete !== 'boolean' ||
      !Array.isArray(transition.emissions)
    ) {
      throw new Error('invalid journey event order transition');
    }
    const flowId = label(transition.flowId);
    const stateId = label(transition.stateId);
    const actionId = label(transition.actionId);
    const key = transitionKey(flowId, stateId, actionId);
    if (result.has(key)) throw new Error('duplicate journey event order transition');
    if (transition.emissions.length > MAX_EMISSIONS_PER_TRANSITION)
      throw new Error('invalid or oversized input');
    const seenSequence = new Set<number>();
    const seenIdentity = new Set<string>();
    let duplicateSequence = false;
    let duplicateIdentity = false;
    const emissions = transition.emissions.map((emission: JourneyOrderedEmission) => {
      if (
        !emission ||
        typeof emission !== 'object' ||
        !Number.isSafeInteger(emission.sequence) ||
        emission.sequence < 1 ||
        emission.sequence > MAX_SEQUENCE
      ) {
        throw new Error('invalid journey event order sequence');
      }
      const identity = { event: emission.event, path: emission.path, line: emission.line };
      // Delegate event, path, line and property validation to the normalized emission checker.
      checkAnalyticsEventEmissions({
        schema: { complete: false, events: [] },
        emissions: [{ ...identity, properties: [], hasDynamicProperties: false }],
      });
      const id = emissionKey(identity);
      if (seenSequence.has(emission.sequence)) duplicateSequence = true;
      if (seenIdentity.has(id)) duplicateIdentity = true;
      seenSequence.add(emission.sequence);
      seenIdentity.add(id);
      return { ...identity, sequence: emission.sequence };
    });
    result.set(key, {
      flowId,
      stateId,
      actionId,
      complete: transition.complete,
      emissions,
      duplicateSequence,
      duplicateIdentity,
    });
  }
  return result;
}

function orderMap(transition: NormalizedTransition): Map<string, number> {
  return new Map(
    transition.emissions.map((emission) => [emissionKey(emission), emission.sequence]),
  );
}

/** Compares relative order only for retained, uniquely identified emissions in matching transitions. */
export function compareJourneyEventOrderDrift(
  input: JourneyEventOrderDriftInput,
): JourneyEventOrderDriftResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const base = {
    validatorVersion: JOURNEY_EVENT_ORDER_DRIFT_VERSION as typeof JOURNEY_EVENT_ORDER_DRIFT_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (!input.before.complete || !input.after.complete) {
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [
        { code: 'inconclusive', reason: 'incomplete-inventory', evidenceLevel: 'model_inferred' },
      ],
    };
  }

  const diagnostics: JourneyEventOrderDriftDiagnostic[] = [];
  let inconclusive = false;
  const keys = [...before.keys()].filter((key) => after.has(key)).sort(compareStrings);
  for (const key of keys) {
    const previous = before.get(key)!;
    const current = after.get(key)!;
    const context = {
      flowId: previous.flowId,
      stateId: previous.stateId,
      actionId: previous.actionId,
    };
    let reason:
      Extract<JourneyEventOrderDriftDiagnostic, { code: 'inconclusive' }>['reason'] | undefined;
    if (!previous.complete || !current.complete) reason = 'incomplete-trace';
    else if (previous.duplicateSequence || current.duplicateSequence)
      reason = 'duplicate-sequence-position';
    else if (previous.duplicateIdentity || current.duplicateIdentity)
      reason = 'ambiguous-repetition';
    if (reason) {
      inconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason,
        ...context,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const beforeOrder = orderMap(previous);
    const afterOrder = orderMap(current);
    const retained = [...beforeOrder.keys()]
      .filter((identity) => afterOrder.has(identity))
      .sort(compareStrings);
    const witnesses: Extract<JourneyEventOrderDriftDiagnostic, { code: 'order-changed' }>[] = [];
    for (let left = 0; left < retained.length; left += 1) {
      for (let right = left + 1; right < retained.length; right += 1) {
        const firstId = retained[left]!;
        const secondId = retained[right]!;
        const beforeFirst = beforeOrder.get(firstId)!;
        const beforeSecond = beforeOrder.get(secondId)!;
        const afterFirst = afterOrder.get(firstId)!;
        const afterSecond = afterOrder.get(secondId)!;
        if (beforeFirst < beforeSecond === afterFirst < afterSecond) continue;
        const first = JSON.parse(firstId) as [string, string, number];
        const second = JSON.parse(secondId) as [string, string, number];
        const toIdentity = ([event, path, line]: [string, string, number]): EmissionIdentity => ({
          event,
          path,
          line,
        });
        witnesses.push({
          code: 'order-changed',
          ...context,
          before: {
            first: toIdentity(beforeFirst < beforeSecond ? first : second),
            second: toIdentity(beforeFirst < beforeSecond ? second : first),
          },
          after: {
            first: toIdentity(afterFirst < afterSecond ? first : second),
            second: toIdentity(afterFirst < afterSecond ? second : first),
          },
          evidenceLevel: 'model_inferred',
        });
      }
    }
    if (witnesses.length)
      diagnostics.push(
        witnesses.sort((a, b) =>
          compareStrings(JSON.stringify(a.before), JSON.stringify(b.before)),
        )[0]!,
      );
  }
  return { ...base, status: inconclusive ? 'inconclusive' : 'complete', diagnostics };
}
