import type {
  JourneyFeedbackInventory,
  JourneyFeedbackSource,
} from './journey-transition-feedback.js';

/** Offline comparison of pending UI states where feedback remains visible but repeat actions re-enable. */
export const JOURNEY_PENDING_REPEAT_ACTIONS_VERSION = '1.0.0';

export interface JourneyPendingRepeatActionRecord {
  readonly flowId: string;
  readonly stepId: string;
  readonly actionId: string;
  /** Resolved disabled state of the retained action while the step is pending. */
  readonly disabled: boolean | 'unknown';
  /** Whether dynamic presentation or control resolution is known. */
  readonly dynamicState?: 'known' | 'unknown';
  /** Optional source location on head (overrides state-level location when present). */
  readonly source?: JourneyFeedbackSource;
}

export interface JourneyPendingRepeatActionInventory {
  readonly complete: boolean;
  readonly actions: readonly JourneyPendingRepeatActionRecord[];
}

export interface JourneyPendingRepeatActionsInput {
  /** Base pending-state inventory matching journey-transition-feedback. */
  readonly before: JourneyFeedbackInventory;
  /** Head pending-state inventory matching journey-transition-feedback. */
  readonly after: JourneyFeedbackInventory;
  /** Explicit inventory of retained actions and their resolved disabled states on head. */
  readonly retainedActions: JourneyPendingRepeatActionInventory;
}

export interface JourneyPendingRepeatActionObservation {
  readonly code: 'repeat-action-reenabled-while-pending';
  readonly flowId: string;
  readonly stepId: string;
  readonly actionId: string;
  readonly source?: JourneyFeedbackSource;
  readonly afterLoadingIndicators: readonly string[];
  readonly afterProgressFeedback: readonly string[];
  /** Always false: configuration alone does not confirm a runtime duplicate submission. */
  readonly duplicateSubmissionConfirmed: false;
  readonly evidenceLevel: 'model_inferred';
}

export type JourneyPendingRepeatActionDiagnostic =
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'unknown-dynamic-state';
      readonly flowId: string;
      readonly stepId: string;
      readonly actionId?: string;
      readonly source?: JourneyFeedbackSource;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'conflicting-action-state';
      readonly flowId: string;
      readonly stepId: string;
      readonly actionId: string;
      readonly source?: JourneyFeedbackSource;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyPendingRepeatActionsResult {
  readonly validatorVersion: typeof JOURNEY_PENDING_REPEAT_ACTIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly JourneyPendingRepeatActionObservation[];
  readonly diagnostics: readonly JourneyPendingRepeatActionDiagnostic[];
}

const MAX_STATES = 5_000;
const MAX_ACTIONS = 10_000;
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

interface NormalizedRetainedAction {
  readonly flowId: string;
  readonly stepId: string;
  readonly actionId: string;
  readonly disabled: boolean | 'unknown';
  readonly dynamicState: 'known' | 'unknown';
  readonly source?: JourneyFeedbackSource;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isValidLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_LABEL_LENGTH &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  );
}

function validateLabel(value: unknown, errorMessage: string): string {
  if (!isValidLabel(value)) {
    throw new Error(errorMessage);
  }
  return value;
}

function validateSource(value: unknown, errorMessage: string): JourneyFeedbackSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(errorMessage);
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
    throw new Error(errorMessage);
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
    unique.add(validateLabel(item, 'invalid journey pending state'));
  }
  return [...unique].sort(compareStrings);
}

function stateKey(flowId: string, stepId: string): string {
  return JSON.stringify([flowId, stepId]);
}

function actionKey(flowId: string, stepId: string, actionId: string): string {
  return JSON.stringify([flowId, stepId, actionId]);
}

function normalizeStateInventory(
  value: JourneyFeedbackInventory,
): Map<string, NormalizedPendingState> {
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
    const flowId = validateLabel(item.flowId, 'invalid journey pending state');
    const stepId = validateLabel(item.stepId, 'invalid journey pending state');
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
    const source =
      item.source === undefined
        ? undefined
        : validateSource(item.source, 'invalid journey pending state');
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

function normalizeActionInventory(
  value: JourneyPendingRepeatActionInventory,
): Map<string, NormalizedRetainedAction> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.actions)
  ) {
    throw new Error('invalid journey pending repeat action inventory');
  }
  if (value.actions.length > MAX_ACTIONS) {
    throw new Error('invalid or oversized input');
  }

  const byKey = new Map<string, NormalizedRetainedAction>();
  for (const item of value.actions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('invalid journey pending repeat action');
    }
    const flowId = validateLabel(item.flowId, 'invalid journey pending repeat action');
    const stepId = validateLabel(item.stepId, 'invalid journey pending repeat action');
    const actionId = validateLabel(item.actionId, 'invalid journey pending repeat action');
    const key = actionKey(flowId, stepId, actionId);
    if (byKey.has(key)) {
      throw new Error('invalid journey pending repeat action');
    }
    if (typeof item.disabled !== 'boolean' && item.disabled !== 'unknown') {
      throw new Error('invalid journey pending repeat action');
    }
    if (
      item.dynamicState !== undefined &&
      item.dynamicState !== 'known' &&
      item.dynamicState !== 'unknown'
    ) {
      throw new Error('invalid journey pending repeat action');
    }
    const source =
      item.source === undefined
        ? undefined
        : validateSource(item.source, 'invalid journey pending repeat action');
    byKey.set(key, {
      flowId,
      stepId,
      actionId,
      disabled: item.disabled,
      dynamicState: item.dynamicState ?? 'known',
      ...(source ? { source } : {}),
    });
  }
  return byKey;
}

function hasVisibleFeedback(state: NormalizedPendingState): boolean {
  return state.loadingIndicators.length > 0 || state.progressFeedback.length > 0;
}

/**
 * Compares surviving pending states where visible feedback remains present on head
 * to detect previously disabled repeat actions that were retained and became enabled.
 */
export function compareJourneyPendingRepeatActions(
  input: JourneyPendingRepeatActionsInput,
): JourneyPendingRepeatActionsResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid input');
  }
  // Validate all inventories even when one is incomplete so malformed inputs fail consistently.
  const before = normalizeStateInventory(input.before);
  const after = normalizeStateInventory(input.after);
  const retainedActions = normalizeActionInventory(input.retainedActions);
  const baseResult = {
    validatorVersion:
      JOURNEY_PENDING_REPEAT_ACTIONS_VERSION as typeof JOURNEY_PENDING_REPEAT_ACTIONS_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };

  if (!input.before.complete || !input.after.complete || !input.retainedActions.complete) {
    return {
      ...baseResult,
      status: 'inconclusive',
      observations: [],
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-inventory',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  }

  const observations: JourneyPendingRepeatActionObservation[] = [];
  const diagnostics: JourneyPendingRepeatActionDiagnostic[] = [];
  let inconclusive = false;

  for (const key of [...before.keys()].sort(compareStrings)) {
    const previous = before.get(key)!;
    const current = after.get(key);
    if (!current) continue;
    if (!hasVisibleFeedback(current)) continue;
    if (previous.disabledRepeatActions.length === 0) continue;

    const stateSource = current.source ?? previous.source;
    if (previous.dynamicPresentation === 'unknown' || current.dynamicPresentation === 'unknown') {
      inconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        reason: 'unknown-dynamic-state',
        flowId: current.flowId,
        stepId: current.stepId,
        ...(stateSource ? { source: { ...stateSource } } : {}),
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const afterDisabledSet = new Set(current.disabledRepeatActions);

    for (const actionId of previous.disabledRepeatActions) {
      const retained = retainedActions.get(actionKey(current.flowId, current.stepId, actionId));
      // Removed or renamed actions are not reported as newly enabled.
      if (!retained) continue;

      const source = retained.source ?? current.source ?? previous.source;
      if (retained.dynamicState === 'unknown' || retained.disabled === 'unknown') {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'unknown-dynamic-state',
          flowId: current.flowId,
          stepId: current.stepId,
          actionId,
          ...(source ? { source: { ...source } } : {}),
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (retained.disabled === true) continue;

      if (afterDisabledSet.has(actionId)) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'conflicting-action-state',
          flowId: current.flowId,
          stepId: current.stepId,
          actionId,
          ...(source ? { source: { ...source } } : {}),
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      observations.push({
        code: 'repeat-action-reenabled-while-pending',
        flowId: current.flowId,
        stepId: current.stepId,
        actionId,
        ...(source ? { source: { ...source } } : {}),
        afterLoadingIndicators: [...current.loadingIndicators],
        afterProgressFeedback: [...current.progressFeedback],
        duplicateSubmissionConfirmed: false,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return {
    ...baseResult,
    status: inconclusive ? 'inconclusive' : 'complete',
    observations,
    diagnostics,
  };
}
