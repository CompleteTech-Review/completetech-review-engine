/** Offline comparison of normalized form retention metadata across submission paths. */
export const JOURNEY_FORM_VALUE_RETENTION_VERSION = '1.0.0';

export interface JourneyFormField {
  readonly flowId: string;
  readonly stepId: string;
  readonly actionId: string;
  readonly fieldId: string;
  readonly label?: string;
  readonly retentionExpectation: 'retain' | 'clear';
}
export interface JourneyFormTransition {
  readonly flowId: string;
  readonly stepId: string;
  readonly actionId: string;
  readonly outcome: 'error' | 'success';
  /** Error exits are separate retry paths, even when they share a retry action. */
  readonly errorExitId?: string;
  readonly fields: readonly {
    readonly fieldId: string;
    readonly resetBehavior: 'retained' | 'reset' | 'unknown';
  }[];
}
export interface JourneyFormInventory {
  readonly complete: boolean;
  readonly fields: readonly JourneyFormField[];
  readonly transitions: readonly JourneyFormTransition[];
}
export interface JourneyFormValueRetentionInput {
  readonly previous: JourneyFormInventory;
  readonly head: JourneyFormInventory;
}
export type JourneyFormValueRetentionDiagnostic =
  | {
      readonly code: 'retained-value-now-reset';
      readonly flowId: string;
      readonly stepId: string;
      readonly actionId: string;
      readonly errorExitId: string;
      readonly fieldId: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const MAX_FIELDS = 10_000;
const MAX_TRANSITIONS = 20_000;
const MAX_OBSERVATIONS = 100_000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const fieldKey = (f: Pick<JourneyFormField, 'flowId' | 'stepId' | 'actionId' | 'fieldId'>) =>
  JSON.stringify([f.flowId, f.stepId, f.actionId, f.fieldId]);
const transitionKey = (t: JourneyFormTransition) =>
  JSON.stringify([t.flowId, t.stepId, t.actionId, t.outcome, t.errorExitId ?? '']);

function readInventory(value: JourneyFormInventory) {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.fields) ||
    value.fields.length > MAX_FIELDS ||
    !Array.isArray(value.transitions) ||
    value.transitions.length > MAX_TRANSITIONS
  )
    throw new Error('invalid normalized journey form input');
  const fields = new Map<string, JourneyFormField>();
  for (const field of value.fields) {
    if (
      !field ||
      typeof field !== 'object' ||
      !validId(field.flowId) ||
      !validId(field.stepId) ||
      !validId(field.actionId) ||
      !validId(field.fieldId) ||
      (field.label !== undefined &&
        (typeof field.label !== 'string' || field.label.length > 256)) ||
      !['retain', 'clear'].includes(field.retentionExpectation)
    )
      throw new Error('invalid normalized journey form field');
    const key = fieldKey(field);
    if (fields.has(key)) throw new Error('duplicate journey form field');
    fields.set(key, { ...field });
  }
  let observationCount = 0;
  const transitions = new Map<string, JourneyFormTransition>();
  for (const transition of value.transitions) {
    if (
      !transition ||
      typeof transition !== 'object' ||
      !validId(transition.flowId) ||
      !validId(transition.stepId) ||
      !validId(transition.actionId) ||
      !['error', 'success'].includes(transition.outcome) ||
      (transition.outcome === 'error'
        ? !validId(transition.errorExitId)
        : transition.errorExitId !== undefined) ||
      !Array.isArray(transition.fields)
    )
      throw new Error('invalid normalized journey form transition');
    observationCount += transition.fields.length;
    if (observationCount > MAX_OBSERVATIONS)
      throw new Error('invalid normalized journey form transition');
    const key = transitionKey(transition);
    if (transitions.has(key)) throw new Error('duplicate journey form transition');
    const seen = new Set<string>();
    for (const observation of transition.fields) {
      if (
        !observation ||
        typeof observation !== 'object' ||
        !validId(observation.fieldId) ||
        !['retained', 'reset', 'unknown'].includes(observation.resetBehavior) ||
        seen.has(observation.fieldId)
      )
        throw new Error('invalid normalized journey form observation');
      seen.add(observation.fieldId);
    }
    transitions.set(key, {
      ...transition,
      fields: transition.fields.map((f: JourneyFormTransition['fields'][number]) => ({ ...f })),
    });
  }
  return { fields, transitions };
}

/** Reports only confirmed retained-to-reset changes on matching error retry paths. */
export function compareJourneyFormValueRetention(input: JourneyFormValueRetentionInput) {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized journey form input');
  const previous = readInventory(input.previous);
  const head = readInventory(input.head);
  const inconclusive = () => ({
    version: JOURNEY_FORM_VALUE_RETENTION_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.previous.complete || !input.head.complete) return inconclusive();
  const diagnostics: JourneyFormValueRetentionDiagnostic[] = [];
  for (const [pathKey, priorPath] of previous.transitions) {
    if (priorPath.outcome !== 'error') continue;
    const currentPath = head.transitions.get(pathKey);
    if (!currentPath) continue;
    for (const priorObservation of priorPath.fields) {
      if (priorObservation.resetBehavior !== 'retained') continue;
      const priorField = previous.fields.get(
        fieldKey({ ...priorPath, fieldId: priorObservation.fieldId }),
      );
      const currentField = head.fields.get(
        fieldKey({ ...currentPath, fieldId: priorObservation.fieldId }),
      );
      const currentObservation = currentPath.fields.find(
        (field) => field.fieldId === priorObservation.fieldId,
      );
      if (
        !priorField ||
        !currentField ||
        !currentObservation ||
        priorField.retentionExpectation !== 'retain' ||
        currentField.retentionExpectation !== 'retain' ||
        currentObservation.resetBehavior !== 'reset'
      )
        continue;
      diagnostics.push({
        code: 'retained-value-now-reset',
        flowId: currentPath.flowId,
        stepId: currentPath.stepId,
        actionId: currentPath.actionId,
        errorExitId: currentPath.errorExitId!,
        fieldId: currentField.fieldId,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  diagnostics.sort((a, b) =>
    a.code === 'inconclusive' || b.code === 'inconclusive'
      ? 0
      : cmp(a.flowId, b.flowId) ||
        cmp(a.stepId, b.stepId) ||
        cmp(a.actionId, b.actionId) ||
        cmp(a.errorExitId, b.errorExitId) ||
        cmp(a.fieldId, b.fieldId),
  );
  return {
    version: JOURNEY_FORM_VALUE_RETENTION_VERSION,
    status: 'complete' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics,
  };
}
