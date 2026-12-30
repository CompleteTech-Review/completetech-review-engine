/** Offline comparison of caller-normalized pending UI states for lost user feedback. */
export const JOURNEY_TRANSITION_FEEDBACK_VERSION = '1.0.0';

export interface JourneyFeedbackSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyPendingState {
  readonly flowId: string;
  readonly stepId: string;
  /** Optional source location supplied by the caller for diagnostics. */
  readonly source?: JourneyFeedbackSource;
  /** Whether dynamic presentation hides or prevents confirming visible feedback. */
  readonly dynamicPresentation?: 'known' | 'unknown';
  /** Declared loading indicators (for example spinner, loading message or skeleton). */
  readonly loadingIndicators: readonly string[];
  /** Declared progress feedback signals (for example progress bar or percentage). */
  readonly progressFeedback: readonly string[];
  /** Repeat actions explicitly disabled while the step is pending. */
  readonly disabledRepeatActions: readonly string[];
}

export interface JourneyFeedbackInventory {
  readonly complete: boolean;
  readonly states: readonly JourneyPendingState[];
}

export interface JourneyTransitionFeedbackInput {
  readonly before: JourneyFeedbackInventory;
  readonly after: JourneyFeedbackInventory;
}

export type JourneyRepeatActionTreatment =
  'none-declared' | 'disabled' | 'partially-disabled' | 'no-longer-disabled' | 'newly-disabled';

export type JourneyTransitionFeedbackDiagnostic =
  | {
      readonly code: 'lost-progress-feedback';
      readonly flowId: string;
      readonly stepId: string;
      readonly source?: JourneyFeedbackSource;
      readonly beforeLoadingIndicators: readonly string[];
      readonly beforeProgressFeedback: readonly string[];
      readonly beforeDisabledRepeatActions: readonly string[];
      readonly afterDisabledRepeatActions: readonly string[];
      readonly repeatActionTreatment: JourneyRepeatActionTreatment;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'unknown-dynamic-presentation';
      readonly flowId: string;
      readonly stepId: string;
      readonly source?: JourneyFeedbackSource;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyTransitionFeedbackResult {
  readonly validatorVersion: typeof JOURNEY_TRANSITION_FEEDBACK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyTransitionFeedbackDiagnostic[];
}

const MAX_STATES = 5_000;
const MAX_SIGNALS_PER_CATEGORY = 64;
const MAX_LABEL_LENGTH = 128;
const MAX_PATH_LENGTH = 512;

interface NormalizedPendingState {
  readonly flowId: string;
  readonly stepId: string;
  readonly source?: JourneyFeedbackSource;
  readonly dynamicPresentation: 'known' | 'unknown';
  readonly loadingIndicators: readonly string[];
  readonly progressFeedback: readonly string[];
  readonly disabledRepeatActions: readonly string[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateLabel(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_LABEL_LENGTH ||
    value.trim() !== value ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  ) {
    throw new Error('invalid journey pending state');
  }
  return value;
}

function validateSource(value: unknown): JourneyFeedbackSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid journey pending state');
  }
  const source = value as JourneyFeedbackSource;
  if (
    typeof source.path !== 'string' ||
    source.path.length === 0 ||
    source.path.length > MAX_PATH_LENGTH ||
    !/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) ||
    !Number.isSafeInteger(source.line) ||
    source.line <= 0
  ) {
    throw new Error('invalid journey pending state');
  }
  return { path: source.path, line: source.line };
}

function normalizeSignals(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    throw new Error('invalid journey pending state');
  }
  if (value.length > MAX_SIGNALS_PER_CATEGORY) {
    throw new Error('invalid or oversized input');
  }
  const unique = new Set<string>();
  for (const item of value) {
    unique.add(validateLabel(item));
  }
  return [...unique].sort(compareStrings);
}

function stateKey(flowId: string, stepId: string): string {
  return JSON.stringify([flowId, stepId]);
}

function normalizeInventory(value: JourneyFeedbackInventory): Map<string, NormalizedPendingState> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.states)
  ) {
    throw new Error('invalid journey feedback inventory');
  }
  if (value.states.length > MAX_STATES) {
    throw new Error('invalid or oversized input');
  }

  const byKey = new Map<string, NormalizedPendingState>();
  for (const item of value.states) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid journey pending state');
    }
    const flowId = validateLabel(item.flowId);
    const stepId = validateLabel(item.stepId);
    const key = stateKey(flowId, stepId);
    if (byKey.has(key)) {
      throw new Error('invalid journey pending state');
    }
    if (
      item.dynamicPresentation !== undefined &&
      item.dynamicPresentation !== 'known' &&
      item.dynamicPresentation !== 'unknown'
    ) {
      throw new Error('invalid journey pending state');
    }
    const source = item.source === undefined ? undefined : validateSource(item.source);
    byKey.set(key, {
      flowId,
      stepId,
      ...(source ? { source } : {}),
      dynamicPresentation: item.dynamicPresentation ?? 'known',
      loadingIndicators: normalizeSignals(item.loadingIndicators),
      progressFeedback: normalizeSignals(item.progressFeedback),
      disabledRepeatActions: normalizeSignals(item.disabledRepeatActions),
    });
  }
  return byKey;
}

function classifyRepeatActions(
  before: readonly string[],
  after: readonly string[],
): JourneyRepeatActionTreatment {
  if (before.length === 0 && after.length === 0) return 'none-declared';
  if (before.length === 0) return 'newly-disabled';
  if (after.length === 0) return 'no-longer-disabled';
  const afterSet = new Set(after);
  const retained = before.filter((action) => afterSet.has(action)).length;
  return retained === before.length ? 'disabled' : 'partially-disabled';
}

function hasVisibleFeedback(state: NormalizedPendingState): boolean {
  return state.loadingIndicators.length > 0 || state.progressFeedback.length > 0;
}

/** Compares surviving pending states by stable flow and step identity. */
export function compareJourneyTransitionFeedback(
  input: JourneyTransitionFeedbackInput,
): JourneyTransitionFeedbackResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  // Validate both inventories even when incomplete so malformed inputs fail consistently.
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const baseResult = {
    validatorVersion:
      JOURNEY_TRANSITION_FEEDBACK_VERSION as typeof JOURNEY_TRANSITION_FEEDBACK_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };

  if (!input.before.complete || !input.after.complete) {
    return {
      ...baseResult,
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-inventory',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  }

  const diagnostics: JourneyTransitionFeedbackDiagnostic[] = [];
  let inconclusive = false;

  for (const key of [...before.keys()].sort(compareStrings)) {
    const previous = before.get(key)!;
    const current = after.get(key);
    if (!current) continue;
    if (!hasVisibleFeedback(previous) || hasVisibleFeedback(current)) continue;

    const source = current.source ?? previous.source;
    if (previous.dynamicPresentation === 'unknown' || current.dynamicPresentation === 'unknown') {
      inconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: 'unknown-dynamic-presentation',
        flowId: current.flowId,
        stepId: current.stepId,
        ...(source ? { source: { ...source } } : {}),
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    diagnostics.push({
      code: 'lost-progress-feedback',
      flowId: current.flowId,
      stepId: current.stepId,
      ...(source ? { source: { ...source } } : {}),
      beforeLoadingIndicators: [...previous.loadingIndicators],
      beforeProgressFeedback: [...previous.progressFeedback],
      beforeDisabledRepeatActions: [...previous.disabledRepeatActions],
      afterDisabledRepeatActions: [...current.disabledRepeatActions],
      repeatActionTreatment: classifyRepeatActions(
        previous.disabledRepeatActions,
        current.disabledRepeatActions,
      ),
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    ...baseResult,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
