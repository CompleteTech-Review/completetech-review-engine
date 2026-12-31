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

export const ARIA_SORT_OWNERSHIP_VERSION = '1.0.0';
const MAX_OBSERVATIONS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

export type AriaSortValue = 'ascending' | 'descending' | 'other' | 'none';

/** One caller-resolved header observation. A null owner means ownership is unresolved. */
export interface AriaSortHeaderObservation extends AriaObservation {
  readonly ownerId: string | null;
  readonly role: 'columnheader' | 'rowheader';
  readonly sortValue: AriaSortValue;
  /** True when the source attribute is dynamic and its normalized value is not reliable. */
  readonly dynamic: boolean;
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function fingerprint(observation: AriaSortHeaderObservation): string {
  return JSON.stringify([
    observation.ownerId,
    observation.role,
    observation.sortValue,
    observation.dynamic,
    observation.rule,
    observation.location.path,
    observation.location.line,
    observation.location.column ?? null,
  ]);
}

/**
 * Finds competing active sort declarations within caller-resolved table/grid owners.
 * It does not resolve ownership, inspect a DOM, execute a checker or infer WCAG mappings.
 */
export function evaluateAriaSortOwnership(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  observations: readonly AriaSortHeaderObservation[],
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: typeof ARIA_SORT_OWNERSHIP_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly uncertain: number;
  readonly unchanged: number;
} {
  if (
    !Array.isArray(observations) ||
    observations.length > MAX_OBSERVATIONS ||
    !Array.isArray(changedFiles)
  )
    throw new Error('invalid normalized input');

  // Validate all rule identities, mappings and locations, including inactive observations.
  mapAriaRuleEvidence(provenance, mappings, observations);
  const changed = indexChangedLines(changedFiles);
  const unique = new Map<string, AriaSortHeaderObservation>();
  const locations = new Map<string, string>();
  let uncertain = 0;

  for (let i = 0; i < observations.length; i++) {
    if (!Object.hasOwn(observations, i)) throw new Error('invalid normalized input');
    const observation = observations[i];
    if (
      !observation ||
      !(observation.ownerId === null || validIdentifier(observation.ownerId)) ||
      !['columnheader', 'rowheader'].includes(observation.role) ||
      !['ascending', 'descending', 'other', 'none'].includes(observation.sortValue) ||
      typeof observation.dynamic !== 'boolean'
    )
      throw new Error('invalid normalized input');

    const path = repositoryRelativePath(observation.location.path, 'invalid_input');
    const normalized = { ...observation, location: { ...observation.location, path } };
    const locationKey = JSON.stringify([
      path,
      observation.location.line,
      observation.location.column ?? null,
    ]);
    const currentFingerprint = fingerprint(normalized);
    const priorAtLocation = locations.get(locationKey);
    if (priorAtLocation !== undefined && priorAtLocation !== currentFingerprint)
      throw new Error('invalid normalized input');
    locations.set(locationKey, currentFingerprint);
    unique.set(currentFingerprint, normalized);
  }

  for (const observation of unique.values())
    if (observation.ownerId === null || observation.dynamic) uncertain++;

  const byOwner = new Map<string, AriaSortHeaderObservation[]>();
  for (const observation of unique.values()) {
    if (observation.ownerId === null || observation.dynamic || observation.sortValue === 'none')
      continue;
    const group = byOwner.get(observation.ownerId) ?? [];
    group.push(observation);
    byOwner.set(observation.ownerId, group);
  }

  const findings: AriaSortHeaderObservation[] = [];
  let unchanged = 0;
  for (const group of byOwner.values()) {
    if (group.length < 2) continue;
    for (const observation of group) {
      const change = matchChange(changed, observation.location.path, observation.location.line);
      if (change === 'changed_line') findings.push(observation);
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
  return { ...mapped, validatorVersion: ARIA_SORT_OWNERSHIP_VERSION, uncertain, unchanged };
}
