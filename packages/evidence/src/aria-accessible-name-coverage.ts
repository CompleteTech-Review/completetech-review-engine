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

/** Pinned checker identity; callers must bind these observations to an authenticated run. */
export const ARIA_ACCESSIBLE_NAME_CHECKER = 'axe-core';
export const ARIA_ACCESSIBLE_NAME_CHECKER_VERSION = '4.10.3';
export const ARIA_ACCESSIBLE_NAME_RULE = 'button-name';
const MAX_OBSERVATIONS = 1000;

export type AccessibleNameStatus =
  'missing' | 'resolved' | 'indeterminate' | 'unavailable' | 'unsupported';

export interface AccessibleNameObservation extends AriaObservation {
  /** The checker explicitly evaluated a rule whose purpose is requiring a name. */
  readonly nameRequired: true;
  readonly nameStatus: AccessibleNameStatus;
}

/** Maps confirmed missing names on changed lines; it never executes a checker or DOM. */
export function evaluateAriaAccessibleNameCoverage(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  observations: readonly AccessibleNameObservation[],
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: string;
  readonly mappingVersion: string;
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly inconclusive: number;
  readonly unchanged: number;
} {
  if (
    !provenance ||
    provenance.status !== 'executed' ||
    provenance.tool !== ARIA_ACCESSIBLE_NAME_CHECKER ||
    provenance.toolVersion !== ARIA_ACCESSIBLE_NAME_CHECKER_VERSION ||
    !Array.isArray(observations) ||
    observations.length > MAX_OBSERVATIONS ||
    !Array.isArray(changedFiles)
  )
    throw new Error('invalid normalized input');

  const changed = indexChangedLines(changedFiles);
  // Validate every normalized rule and location, including resolved and unchanged controls.
  mapAriaRuleEvidence(provenance, mappings, observations);
  const failures: AriaObservation[] = [];
  let inconclusive = 0;
  let unchanged = 0;
  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid normalized input');
    const observation = observations[i];
    if (
      !observation ||
      observation.nameRequired !== true ||
      !['missing', 'resolved', 'indeterminate', 'unavailable', 'unsupported'].includes(
        observation.nameStatus,
      )
    )
      throw new Error('invalid normalized input');
    // Validate every location and rule, even when the checker resolved the name.
    if (
      typeof observation.rule !== 'string' ||
      !observation.location ||
      typeof observation.location.path !== 'string' ||
      !Number.isSafeInteger(observation.location.line)
    )
      throw new Error('invalid normalized input');
    const path = repositoryRelativePath(observation.location.path, 'invalid_input');
    const change = matchChange(changed, path, observation.location.line);
    if (change !== 'changed_line') {
      unchanged++;
      continue;
    }
    if (observation.nameStatus === 'missing')
      failures.push({ ...observation, location: { ...observation.location, path } });
    else if (observation.nameStatus !== 'resolved') inconclusive++;
  }

  const mapped = mapAriaRuleEvidence(provenance, mappings, failures);
  return { ...mapped, inconclusive, unchanged };
}
