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

/** Hash the explicitly modeled fields in order, independent of object property order. */
export function digestRecommendationDraft(draft: RecommendationDraft): string {
  if (
    !draft ||
    !nonblank(draft.version) ||
    !Array.isArray(draft.requirements) ||
    !Array.isArray(draft.recommendations)
  ) {
    throw new Error('invalid draft');
  }
  const keys = new Set<string>();
  const ids = new Set<string>();
  const requirements = draft.requirements.map((item) => {
    if (
      !item ||
      !nonblank(item.key) ||
      !keyPattern.test(item.key) ||
      keys.has(item.key) ||
      !nonblank(item.description) ||
      !nonblank(item.source) ||
      !['decided', 'proposed', 'assumption'].includes(item.status)
    ) {
      throw new Error('invalid or repeated requirement');
    }
    keys.add(item.key);
    return [item.key, item.description, item.source, item.status];
  });
  const recommendations = draft.recommendations.map((item) => {
    const rec = item?.recommendation;
    if (
      !item ||
      !nonblank(item.id) ||
      ids.has(item.id) ||
      !nonblank(item.requirementKey) ||
      !keyPattern.test(item.requirementKey) ||
      keys.has(item.requirementKey) ||
      !rec ||
      !nonblank(rec.specialistId) ||
      !nonblank(rec.text) ||
      !['Recommended', 'Standard practice', 'Caution'].includes(rec.label) ||
      (rec.source !== undefined && !nonblank(rec.source))
    ) {
      throw new Error('invalid or repeated recommendation');
    }
    ids.add(item.id);
    keys.add(item.requirementKey);
    return [
      item.id,
      item.requirementKey,
      rec.specialistId,
      rec.text,
      rec.label,
      rec.source ?? null,
    ];
  });
  return createHash('sha256')
    .update(
      JSON.stringify(['recommendation-draft-v1', draft.version, requirements, recommendations]),
    )
    .digest('hex');
}

/** Apply a previously authorized selection without publishing or changing the input. */
export function applyRecommendationDecisions(
  draft: RecommendationDraft,
  selection: RecommendationSelection,
) {
  const digest = digestRecommendationDraft(draft);
  if (
    !selection ||
    selection.version !== draft.version ||
    selection.digest !== digest ||
    !Array.isArray(selection.checkedIds)
  ) {
    throw new Error('invalid or stale selection');
  }
  const known = new Set(draft.recommendations.map((item) => item.id));
  const checked = new Set<string>();
  for (const id of selection.checkedIds) {
    if (!known.has(id) || checked.has(id)) throw new Error('unknown or repeated selection');
    checked.add(id);
  }
  const candidates = draft.recommendations.map((item) => ({
    key: item.requirementKey,
    description: item.recommendation.text,
    status: checked.has(item.id) ? ('decided' as const) : ('proposed' as const),
    recommendationId: item.id,
    recommendation: { ...item.recommendation },
  }));
  return {
    requirements: [...draft.requirements.map((item) => ({ ...item })), ...candidates],
    acceptedKeysNeedingCoverage: candidates
      .filter((item) => item.status === 'decided')
      .map((item) => item.key),
  };
}
