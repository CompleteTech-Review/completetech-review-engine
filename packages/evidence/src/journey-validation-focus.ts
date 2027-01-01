/** Offline comparison of normalized failed-form focus destinations. */
export const JOURNEY_VALIDATION_FOCUS_VERSION = '1.0.0';

const MAX_OBSERVATIONS = 5_000;
const MAX_CONTROLS = 50_000;
const MAX_SUMMARY_LINKS = 50_000;

export interface JourneyValidationFocusSource {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export interface JourneyValidationControl {
  readonly id: string;
  readonly invalid: boolean;
  readonly visible: boolean;
  readonly editable: boolean;
}

export type JourneyValidationFocusDestination =
  | { readonly kind: 'control'; readonly controlId: string }
  | { readonly kind: 'summary'; readonly linkControlIds: readonly string[] };

export interface JourneyValidationFocusObservation {
  readonly journeyId: string;
  readonly formId: string;
  readonly submitId: string;
  readonly failure: 'failed' | 'not_failed' | 'unknown';
  readonly controls: readonly JourneyValidationControl[];
  readonly focus?: JourneyValidationFocusDestination;
  readonly submitSource?: JourneyValidationFocusSource;
  readonly focusSource?: JourneyValidationFocusSource;
}

export interface JourneyValidationFocusRevision {
  readonly observations: readonly JourneyValidationFocusObservation[];
}

export interface JourneyValidationFocusFinding {
  readonly code: 'validation-focus-lost';
  readonly journeyId: string;
  readonly formId: string;
  readonly submitId: string;
  readonly previousTarget: string;
  readonly headTarget: string;
  readonly submitSource?: JourneyValidationFocusSource;
  readonly focusSource?: JourneyValidationFocusSource;
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneyValidationFocusResult {
  readonly version: typeof JOURNEY_VALIDATION_FOCUS_VERSION;
  readonly findings: readonly JourneyValidationFocusFinding[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);

function validSource(value: unknown): value is JourneyValidationFocusSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as JourneyValidationFocusSource;
  return (
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0 &&
    (source.column === undefined || (Number.isSafeInteger(source.column) && source.column > 0))
  );
}

function validateRevision(revision: JourneyValidationFocusRevision): void {
  if (
    !revision ||
    typeof revision !== 'object' ||
    Array.isArray(revision) ||
    !Array.isArray(revision.observations) ||
    revision.observations.length > MAX_OBSERVATIONS
  )
    throw new Error('invalid normalized input');
  const keys = new Set<string>();
  let controls = 0;
  let links = 0;
  for (const observation of revision.observations) {
    if (
      !observation ||
      typeof observation !== 'object' ||
      Array.isArray(observation) ||
      !validId(observation.journeyId) ||
      !validId(observation.formId) ||
      !validId(observation.submitId) ||
      !['failed', 'not_failed', 'unknown'].includes(observation.failure) ||
      !Array.isArray(observation.controls) ||
      (observation.submitSource !== undefined && !validSource(observation.submitSource)) ||
      (observation.focusSource !== undefined && !validSource(observation.focusSource))
    )
      throw new Error('invalid normalized input');
    const key = JSON.stringify([observation.journeyId, observation.formId, observation.submitId]);
    if (keys.has(key)) throw new Error('invalid normalized input');
    keys.add(key);
    controls += observation.controls.length;
    if (controls > MAX_CONTROLS) throw new Error('invalid normalized input');
    const ids = new Set<string>();
    for (const control of observation.controls) {
      if (
        !control ||
        typeof control !== 'object' ||
        Array.isArray(control) ||
        !validId(control.id) ||
        ids.has(control.id) ||
        typeof control.invalid !== 'boolean' ||
        typeof control.visible !== 'boolean' ||
        typeof control.editable !== 'boolean'
      )
        throw new Error('invalid normalized input');
      ids.add(control.id);
    }
    if (observation.focus !== undefined) {
      if (
        !observation.focus ||
        typeof observation.focus !== 'object' ||
        Array.isArray(observation.focus)
      )
        throw new Error('invalid normalized input');
      if (observation.focus.kind === 'control') {
        if (!validId(observation.focus.controlId)) throw new Error('invalid normalized input');
      } else if (observation.focus.kind === 'summary') {
        if (!Array.isArray(observation.focus.linkControlIds))
          throw new Error('invalid normalized input');
        links += observation.focus.linkControlIds.length;
        if (links > MAX_SUMMARY_LINKS) throw new Error('invalid normalized input');
        const seen = new Set<string>();
        for (const id of observation.focus.linkControlIds) {
          if (!validId(id) || seen.has(id)) throw new Error('invalid normalized input');
          seen.add(id);
        }
      } else throw new Error('invalid normalized input');
    }
  }
}

function eligibleIds(observation: JourneyValidationFocusObservation): Set<string> {
  return new Set(
    observation.controls
      .filter((control) => control.invalid && control.visible && control.editable)
      .map((control) => control.id),
  );
}

function focusTarget(
  observation: JourneyValidationFocusObservation,
): { readonly id: string; readonly actionable: boolean } | undefined {
  if (!observation.focus) return undefined;
  const eligible = eligibleIds(observation);
  if (observation.focus.kind === 'control') {
    return {
      id: observation.focus.controlId,
      actionable: eligible.has(observation.focus.controlId),
    };
  }
  const target = [...observation.focus.linkControlIds].sort(compare).find((id) => eligible.has(id));
  return {
    id: target === undefined ? 'summary' : `summary:${target}`,
    actionable: target !== undefined,
  };
}

/** Report a newly lost actionable target across matching normalized failed submissions. */
export function compareJourneyValidationFocus(input: {
  readonly previous: JourneyValidationFocusRevision;
  readonly head: JourneyValidationFocusRevision;
}): JourneyValidationFocusResult {
  if (!input || typeof input !== 'object' || !input.previous || !input.head)
    throw new Error('invalid normalized input');
  validateRevision(input.previous);
  validateRevision(input.head);
  const keyOf = (item: JourneyValidationFocusObservation) =>
    JSON.stringify([item.journeyId, item.formId, item.submitId]);
  const previous = new Map(input.previous.observations.map((item) => [keyOf(item), item]));
  const findings: JourneyValidationFocusFinding[] = [];
  for (const head of input.head.observations) {
    const before = previous.get(keyOf(head));
    if (!before || before.failure !== 'failed' || head.failure !== 'failed') continue;
    const previousTarget = focusTarget(before);
    const headTarget = focusTarget(head);
    // A missing focus observation is inconclusive; only a known, newly invalid destination is evidence.
    if (
      !before.focus ||
      !head.focus ||
      !previousTarget?.actionable ||
      !headTarget ||
      headTarget.actionable
    )
      continue;
    findings.push({
      code: 'validation-focus-lost',
      journeyId: head.journeyId,
      formId: head.formId,
      submitId: head.submitId,
      previousTarget: previousTarget.id,
      headTarget: headTarget.id,
      ...(head.submitSource ? { submitSource: { ...head.submitSource } } : {}),
      ...(head.focusSource ? { focusSource: { ...head.focusSource } } : {}),
      evidenceLevel: 'model_inferred',
    });
  }
  findings.sort(
    (a, b) =>
      compare(a.journeyId, b.journeyId) ||
      compare(a.formId, b.formId) ||
      compare(a.submitId, b.submitId),
  );
  return { version: JOURNEY_VALIDATION_FOCUS_VERSION, findings };
}
