import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import type {
  AriaExecutionProvenance,
  AriaLocation,
  AriaObservation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';

export const ARIA_ACTIVEDESCENDANT_HIDDEN_TARGET_VERSION = '1.0.0';
const MAX_OBSERVATIONS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

export interface AriaActiveDescendantObservation extends AriaObservation {
  /** Explicit document identity; ids are resolved only within this scope. */
  readonly documentId: string;
  /** Caller-resolved owner identity, or null when unresolved. */
  readonly ownerId: string | null;
  /** Caller-resolved target identity, or null when unresolved. */
  readonly targetId: string | null;
  /** Effective accessibility-tree visibility supplied by the caller. */
  readonly effectiveVisibility: 'visible' | 'hidden' | 'dynamic';
  /** Source location of a caller-resolved ancestor responsible for hiding the target. */
  readonly hidingAncestorLocation: AriaLocation | null;
}

export interface AriaActiveDescendantSnapshot {
  readonly complete: boolean;
  readonly observations: readonly AriaActiveDescendantObservation[];
}

function validIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function fingerprint(observation: AriaActiveDescendantObservation): string {
  return JSON.stringify([
    observation.documentId,
    observation.ownerId,
    observation.targetId,
    observation.effectiveVisibility,
    observation.rule,
    observation.location,
    observation.hidingAncestorLocation,
  ]);
}

/**
 * Finds a surviving active-descendant reference whose resolved target changed
 * from visible to hidden between complete caller-supplied snapshots. It does
 * not resolve ARIA references, infer styles, inspect a DOM, or execute a tool.
 */
export function evaluateAriaActivedescendantHiddenTarget(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  before: AriaActiveDescendantSnapshot,
  after: AriaActiveDescendantSnapshot,
  changedFiles: readonly ChangedFile[],
): {
  readonly validatorVersion: typeof ARIA_ACTIVEDESCENDANT_HIDDEN_TARGET_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: ReturnType<typeof mapAriaRuleEvidence>['diagnostics'];
  readonly uncertain: number;
  readonly unchanged: number;
} {
  if (
    !before ||
    before.complete !== true ||
    !after ||
    after.complete !== true ||
    !Array.isArray(before.observations) ||
    !Array.isArray(after.observations) ||
    before.observations.length + after.observations.length > MAX_OBSERVATIONS ||
    !Array.isArray(changedFiles)
  )
    throw new Error('invalid normalized input');

  const all = [...before.observations, ...after.observations];
  mapAriaRuleEvidence(provenance, mappings, all);
  const changed = indexChangedLines(changedFiles);

  const normalize = (items: readonly AriaActiveDescendantObservation[]) => {
    const unique = new Map<string, AriaActiveDescendantObservation>();
    const locations = new Map<string, string>();
    for (let i = 0; i < items.length; i++) {
      if (!Object.hasOwn(items, i)) throw new Error('invalid normalized input');
      const item = items[i];
      if (
        !item ||
        !validIdentifier(item.documentId) ||
        !(item.ownerId === null || validIdentifier(item.ownerId)) ||
        !(item.targetId === null || validIdentifier(item.targetId)) ||
        !['visible', 'hidden', 'dynamic'].includes(item.effectiveVisibility) ||
        !(
          item.hidingAncestorLocation === null ||
          (typeof item.hidingAncestorLocation === 'object' &&
            !Array.isArray(item.hidingAncestorLocation))
        )
      )
        throw new Error('invalid normalized input');
      const path = repositoryRelativePath(item.location.path, 'invalid_input');
      const normalized = { ...item, location: { ...item.location, path } };
      const locKey = JSON.stringify([path, item.location.line, item.location.column ?? null]);
      const value = fingerprint(normalized);
      const previous = locations.get(locKey);
      if (previous !== undefined && previous !== value) throw new Error('invalid normalized input');
      locations.set(locKey, value);
      unique.set(value, normalized);
      if (item.hidingAncestorLocation) {
        mapAriaRuleEvidence(provenance, mappings, [
          {
            rule: item.rule,
            location: item.hidingAncestorLocation,
          },
        ]);
      }
    }
    return [...unique.values()];
  };

  const prior = normalize(before.observations);
  const current = normalize(after.observations);
  let uncertain = 0;
  for (const item of [...prior, ...current])
    if (item.ownerId === null || item.targetId === null || item.effectiveVisibility === 'dynamic')
      uncertain++;

  const key = (item: AriaActiveDescendantObservation) =>
    JSON.stringify([item.documentId, item.ownerId, item.targetId]);
  const priorByReference = new Map<string, AriaActiveDescendantObservation>();
  for (const item of prior)
    if (item.ownerId !== null && item.targetId !== null) priorByReference.set(key(item), item);

  const findings = new Map<string, AriaObservation>();
  let unchanged = 0;
  for (const item of current) {
    if (item.ownerId === null || item.targetId === null || item.effectiveVisibility !== 'hidden')
      continue;
    const old = priorByReference.get(key(item));
    if (!old || old.effectiveVisibility !== 'visible') continue;
    const sources = [item.location, item.hidingAncestorLocation].filter(
      (location): location is AriaLocation => location !== null,
    );
    const changedSources = sources.filter(
      (location) => matchChange(changed, location.path, location.line) === 'changed_line',
    );
    if (changedSources.length === 0) {
      unchanged++;
      continue;
    }
    for (const location of changedSources) {
      const normalized = {
        ...location,
        path: repositoryRelativePath(location.path, 'invalid_input'),
      };
      findings.set(
        JSON.stringify([item.rule, normalized.path, normalized.line, normalized.column ?? null]),
        {
          rule: item.rule,
          location: normalized,
        },
      );
    }
  }

  const ordered = [...findings.values()].sort((left, right) => {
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
  const mapped = mapAriaRuleEvidence(provenance, mappings, ordered);
  return {
    ...mapped,
    validatorVersion: ARIA_ACTIVEDESCENDANT_HIDDEN_TARGET_VERSION,
    uncertain,
    unchanged,
  };
}
