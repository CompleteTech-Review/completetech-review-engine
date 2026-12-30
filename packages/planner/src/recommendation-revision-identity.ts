import type { DraftRequirement } from './draft-corrections.js';
import type { RecommendationDraft } from './recommendation-decisions.js';
import type { DraftRecommendation } from './specialist-engagement-summary.js';

export interface RecommendationIdentityRecord extends DraftRecommendation {
  readonly id: string;
  readonly requirementKey: string;
}

/** Durable assignments retained by the caller between draft revisions. */
export interface RecommendationIdentityHistory {
  readonly recommendations: readonly RecommendationIdentityRecord[];
  readonly reservedRequirementKeys: readonly string[];
}

export interface RecommendationRevisionInput {
  readonly version: string;
  readonly requirements: readonly DraftRequirement[];
  readonly recommendations: readonly DraftRecommendation[];
}

const keyPattern = /^REQ-(?:0[1-9]|[1-9][0-9]|[1-9][0-9]{2})$/u;
const nonblank = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function signature(recommendation: DraftRecommendation): string {
  return JSON.stringify([
    recommendation.specialistId,
    recommendation.text,
    recommendation.label,
    recommendation.source ?? null,
  ]);
}

function validateRecommendation(value: DraftRecommendation): DraftRecommendation {
  if (
    !value ||
    !nonblank(value.specialistId) ||
    !nonblank(value.text) ||
    !['Recommended', 'Standard practice', 'Caution'].includes(value.label) ||
    (value.source !== undefined && !nonblank(value.source))
  ) {
    throw new Error('invalid recommendation');
  }
  return value.source === undefined
    ? { specialistId: value.specialistId, text: value.text, label: value.label }
    : {
        specialistId: value.specialistId,
        text: value.text,
        label: value.label,
        source: value.source,
      };
}

/** Carry recommendation assignments across revisions and reserve every issued requirement key. */
export function reviseRecommendationIdentities(
  input: RecommendationRevisionInput,
  history: RecommendationIdentityHistory,
): Readonly<{ draft: RecommendationDraft; history: RecommendationIdentityHistory }> {
  if (
    !input ||
    !nonblank(input.version) ||
    !Array.isArray(input.requirements) ||
    !Array.isArray(input.recommendations)
  ) {
    throw new Error('invalid recommendation revision');
  }
  if (
    !history ||
    !Array.isArray(history.recommendations) ||
    !Array.isArray(history.reservedRequirementKeys)
  ) {
    throw new Error('invalid or repeated recommendation history');
  }

  const records: RecommendationIdentityRecord[] = [];
  const signatures = new Set<string>();
  const ids = new Set<string>();
  const assignedKeys = new Set<string>();
  const reservedKeys = new Set<string>();
  for (const key of history.reservedRequirementKeys) {
    if (!nonblank(key) || !keyPattern.test(key) || reservedKeys.has(key)) {
      throw new Error('invalid or repeated recommendation history');
    }
    reservedKeys.add(key);
  }
  for (const record of history.recommendations) {
    const recommendation = validateRecommendation(record);
    if (
      !nonblank(record.id) ||
      !nonblank(record.requirementKey) ||
      !keyPattern.test(record.requirementKey) ||
      signatures.has(signature(recommendation)) ||
      ids.has(record.id) ||
      assignedKeys.has(record.requirementKey) ||
      !reservedKeys.has(record.requirementKey)
    ) {
      throw new Error('invalid or repeated recommendation history');
    }
    signatures.add(signature(recommendation));
    ids.add(record.id);
    assignedKeys.add(record.requirementKey);
    records.push({ ...recommendation, id: record.id, requirementKey: record.requirementKey });
  }

  const regularKeys = new Set<string>();
  for (const requirement of input.requirements) {
    if (
      !requirement ||
      !nonblank(requirement.key) ||
      !keyPattern.test(requirement.key) ||
      regularKeys.has(requirement.key)
    ) {
      throw new Error('invalid or repeated requirement');
    }
    if (assignedKeys.has(requirement.key)) {
      throw new Error('requirement key is reserved for a recommendation');
    }
    regularKeys.add(requirement.key);
    reservedKeys.add(requirement.key);
  }

  const currentSignatures = new Set<string>();
  const recommendations = input.recommendations.map((raw) => {
    const recommendation = validateRecommendation(raw);
    const fingerprint = signature(recommendation);
    if (currentSignatures.has(fingerprint)) throw new Error('invalid or repeated recommendation');
    currentSignatures.add(fingerprint);
    const prior = records.find((item) => signature(item) === fingerprint);
    if (prior) return { id: prior.id, requirementKey: prior.requirementKey, recommendation };

    let idNumber = 1;
    while (ids.has(`rec-${idNumber}`)) idNumber++;
    let keyNumber = 1;
    while (reservedKeys.has(`REQ-${String(keyNumber).padStart(2, '0')}`)) keyNumber++;
    if (keyNumber > 999) throw new Error('recommendation requirement key space exhausted');
    const id = `rec-${idNumber}`;
    const requirementKey = `REQ-${String(keyNumber).padStart(2, '0')}`;
    ids.add(id);
    assignedKeys.add(requirementKey);
    reservedKeys.add(requirementKey);
    const record = { ...recommendation, id, requirementKey };
    records.push(record);
    return { id, requirementKey, recommendation };
  });

  return {
    draft: { version: input.version, requirements: input.requirements, recommendations },
    history: { recommendations: records, reservedRequirementKeys: [...reservedKeys] },
  };
}
