import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import type {
  AriaExecutionProvenance,
  AriaObservation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';

export const ARIA_DISABLED_FOCUS_ACTIONS_VERSION = '1.0.0';
const MAX_OBSERVATIONS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

interface ScopedObservation extends AriaObservation {
  readonly documentId: string;
  readonly stateId: string;
  readonly controlId: string;
  readonly nativeDisabled: boolean;
}

export interface AriaDisabledStateObservation extends ScopedObservation {
  readonly kind: 'disabled';
  readonly ariaDisabled: true;
}

export interface AriaActivationObservation extends ScopedObservation {
  readonly kind: 'activation';
  readonly action: string;
  readonly modality: 'keyboard' | 'pointer';
  readonly certainty: 'unconditional' | 'guarded' | 'unresolved';
}

export interface AriaFocusObservation extends ScopedObservation {
  readonly kind: 'focus';
  readonly action: string;
  readonly modality: 'keyboard' | 'pointer';
  readonly certainty: 'focus';
}

export type AriaDisabledFocusActionObservation =
  AriaDisabledStateObservation | AriaActivationObservation | AriaFocusObservation;

function invalid(): never {
  throw new Error('invalid normalized input');
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function fingerprint(observation: AriaDisabledFocusActionObservation): string {
  return JSON.stringify([
    observation.kind,
    observation.documentId,
    observation.stateId,
    observation.controlId,
    observation.kind === 'disabled' ? observation.ariaDisabled : observation.action,
    observation.kind === 'disabled' ? null : observation.modality,
    observation.kind === 'disabled' ? null : observation.certainty,
    observation.nativeDisabled,
    observation.rule,
  ]);
}

/**
 * Finds explicit aria-disabled controls with caller-proven unconditional activation in the
 * same caller-normalized document and UI state. It does not inspect source or execute handlers.
 */
export function evaluateAriaDisabledFocusActions(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  observations: readonly AriaDisabledFocusActionObservation[],
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: typeof ARIA_DISABLED_FOCUS_ACTIONS_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly ambiguous: number;
  readonly unchanged: number;
} {
  if (
    !Array.isArray(observations) ||
    observations.length > MAX_OBSERVATIONS ||
    !Array.isArray(changedFiles)
  )
    invalid();
  // The shared, versioned ARIA mapper validates provenance, rule mappings and every source location.
  mapAriaRuleEvidence(provenance, mappings, observations);
  const changed = indexChangedLines(changedFiles);
  const facts = new Map<string, Map<string, AriaDisabledFocusActionObservation>>();
  const ambiguousKeys = new Set<string>();
  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) invalid();
    const item = observations[i];
    if (
      !item ||
      !validId(item.documentId) ||
      !validId(item.stateId) ||
      !validId(item.controlId) ||
      typeof item.nativeDisabled !== 'boolean' ||
      (item.kind !== 'disabled' && item.kind !== 'activation' && item.kind !== 'focus') ||
      (item.kind === 'disabled' && item.ariaDisabled !== true) ||
      (item.kind !== 'disabled' &&
        (typeof item.action !== 'string' || item.action.length < 1 || item.action.length > 64)) ||
      (item.kind !== 'disabled' && !['keyboard', 'pointer'].includes(item.modality)) ||
      (item.kind === 'activation' &&
        !['unconditional', 'guarded', 'unresolved'].includes(item.certainty)) ||
      (item.kind === 'focus' && item.certainty !== 'focus')
    )
      invalid();
    const scope = JSON.stringify([item.documentId, item.stateId, item.controlId]);
    const key = fingerprint(item);
    const group = facts.get(scope) ?? new Map<string, AriaDisabledFocusActionObservation>();
    // Conflicting claims for the same fact identity make that control-state inconclusive.
    const factIdentity = JSON.stringify([
      item.kind,
      item.kind === 'disabled' ? null : item.action,
      item.kind === 'disabled' ? null : item.modality,
    ]);
    const prior = [...group.values()].find(
      (candidate) =>
        JSON.stringify([
          candidate.kind,
          candidate.kind === 'disabled' ? null : candidate.action,
          candidate.kind === 'disabled' ? null : candidate.modality,
        ]) === factIdentity,
    );
    if (prior && fingerprint(prior) !== key) ambiguousKeys.add(scope);
    group.set(key, {
      ...item,
      location: {
        ...item.location,
        path: repositoryRelativePath(item.location.path, 'invalid_input'),
      },
    });
    facts.set(scope, group);
  }

  const findings: AriaObservation[] = [];
  const ambiguous = ambiguousKeys.size;
  let unchanged = 0;
  for (const [scope, group] of facts) {
    if (ambiguousKeys.has(scope)) continue;
    const entries = [...group.values()];
    const enabledAriaState = entries.some(
      (entry) => entry.kind === 'disabled' && entry.ariaDisabled === true && !entry.nativeDisabled,
    );
    if (!enabledAriaState) continue;
    for (const entry of entries) {
      if (
        entry.kind !== 'activation' ||
        entry.certainty !== 'unconditional' ||
        entry.nativeDisabled
      )
        continue;
      const path = repositoryRelativePath(entry.location.path, 'invalid_input');
      if (matchChange(changed, path, entry.location.line) === 'changed_line')
        findings.push({ rule: entry.rule, location: { ...entry.location, path } });
      else unchanged++;
    }
  }
  findings.sort((left, right) => {
    const a = JSON.stringify([
      left.location.path,
      left.location.line,
      left.location.column ?? 0,
      left.rule,
    ]);
    const b = JSON.stringify([
      right.location.path,
      right.location.line,
      right.location.column ?? 0,
      right.rule,
    ]);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const mapped = mapAriaRuleEvidence(provenance, mappings, findings);
  return { ...mapped, validatorVersion: ARIA_DISABLED_FOCUS_ACTIONS_VERSION, ambiguous, unchanged };
}
