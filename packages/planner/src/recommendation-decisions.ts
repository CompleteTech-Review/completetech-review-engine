import { createHash } from 'node:crypto';
import type { DraftRequirement } from './draft-corrections.js';
import type { DraftRecommendation } from './specialist-engagement-summary.js';

/** The complete draft projection to which a selection is bound. IDs and keys are caller assigned. */
export interface RecommendationDraft {
  readonly version: string;
  readonly requirements: readonly DraftRequirement[];
  readonly recommendations: readonly Readonly<{
    id: string;
    requirementKey: string;
    recommendation: DraftRecommendation;
  }>[];
}

export interface RecommendationSelection {
  readonly version: string;
  readonly digest: string;
  readonly checkedIds: readonly string[];
}

const nonblank = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const keyPattern = /^REQ-(?:0[1-9]|[1-9][0-9]|[1-9][0-9]{2})$/u;

/** Capture and validate modeled fields once, including fields supplied by getters. */
function snapshotDraft(draft: RecommendationDraft, includeMetadata = false): RecommendationDraft {
  if (!draft) throw new Error('invalid draft');
  const { version, requirements: inputRequirements, recommendations: inputRecommendations } = draft;
  if (
    !nonblank(version) ||
    !Array.isArray(inputRequirements) ||
    !Array.isArray(inputRecommendations)
  ) {
    throw new Error('invalid draft');
  }
  const keys = new Set<string>();
  const ids = new Set<string>();
  const requirements = Array.from(inputRequirements, (item) => {
    if (!item) throw new Error('invalid or repeated requirement');
    const { key, description, source, status } = item;
    if (
      !nonblank(key) ||
      !keyPattern.test(key) ||
      keys.has(key) ||
      !nonblank(description) ||
      !nonblank(source) ||
      !['decided', 'proposed', 'assumption'].includes(status)
    ) {
      throw new Error('invalid or repeated requirement');
    }
    keys.add(key);
    const requirement = { key, description, source, status };
    if (includeMetadata) {
      // Copy extra own values without invoking modeled getters again.
      for (const field of Reflect.ownKeys(item)) {
        if (Object.hasOwn(requirement, field)) continue;
        Object.defineProperty(requirement, field, {
          value: Reflect.get(item, field),
          enumerable: Object.prototype.propertyIsEnumerable.call(item, field),
          configurable: true,
          writable: true,
        });
      }
    }
    return requirement;
  });
  const recommendations = Array.from(inputRecommendations, (item) => {
    if (!item) throw new Error('invalid or repeated recommendation');
    const { id, requirementKey, recommendation: rec } = item;
    if (!rec) throw new Error('invalid or repeated recommendation');
    const { specialistId, text, label, source } = rec;
    if (
      !nonblank(id) ||
      ids.has(id) ||
      !nonblank(requirementKey) ||
      !keyPattern.test(requirementKey) ||
      keys.has(requirementKey) ||
      !nonblank(specialistId) ||
      !nonblank(text) ||
      !['Recommended', 'Standard practice', 'Caution'].includes(label) ||
      (source !== undefined && !nonblank(source))
    ) {
      throw new Error('invalid or repeated recommendation');
    }
    ids.add(id);
    keys.add(requirementKey);
    const recommendation =
      source === undefined ? { specialistId, text, label } : { specialistId, text, label, source };
    return { id, requirementKey, recommendation };
  });
  return { version, requirements, recommendations };
}

function digestSnapshot(draft: RecommendationDraft): string {
  const requirements = draft.requirements.map(({ key, description, source, status }) => [
    key,
    description,
    source,
    status,
  ]);
  const recommendations = draft.recommendations.map(({ id, requirementKey, recommendation }) => [
    id,
    requirementKey,
    recommendation.specialistId,
    recommendation.text,
    recommendation.label,
    recommendation.source ?? null,
  ]);
  return createHash('sha256')
    .update(
      JSON.stringify(['recommendation-draft-v1', draft.version, requirements, recommendations]),
    )
    .digest('hex');
}

/** Hash the explicitly modeled fields in order, independent of object property order. */
export function digestRecommendationDraft(draft: RecommendationDraft): string {
  return digestSnapshot(snapshotDraft(draft));
}

/** Apply a previously authorized selection without publishing or changing the input. */
export function applyRecommendationDecisions(
  draft: RecommendationDraft,
  selection: RecommendationSelection,
) {
  const snapshot = snapshotDraft(draft, true);
  const digest = digestSnapshot(snapshot);
  if (!selection || selection.version !== snapshot.version || selection.digest !== digest) {
    throw new Error('invalid or stale selection');
  }
  const { checkedIds } = selection;
  if (!Array.isArray(checkedIds)) throw new Error('invalid or stale selection');
  const known = new Set(snapshot.recommendations.map((item) => item.id));
  const checked = new Set<string>();
  for (const id of checkedIds) {
    if (!known.has(id) || checked.has(id)) throw new Error('unknown or repeated selection');
    checked.add(id);
  }
  const candidates = snapshot.recommendations.map((item) => ({
    key: item.requirementKey,
    description: item.recommendation.text,
    status: checked.has(item.id) ? ('decided' as const) : ('proposed' as const),
    recommendationId: item.id,
    recommendation: { ...item.recommendation },
  }));
  return {
    requirements: [...snapshot.requirements, ...candidates],
    acceptedKeysNeedingCoverage: candidates
      .filter((item) => item.status === 'decided')
      .map((item) => item.key),
  };
}
