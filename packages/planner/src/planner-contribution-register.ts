export type RecommendationLabel = 'Recommended' | 'Standard practice' | 'Caution';

export interface AssembledContributionDraft {
  readonly tenantId: string;
  readonly repositoryId: string;
  readonly sessionId: string;
  readonly draftId: string;
  readonly recommendations: readonly Readonly<{
    id: string;
    specialistId: string;
    label: RecommendationLabel;
    source?: string;
  }>[];
}

export interface CompletedContributionInterview {
  readonly tenantId: string;
  readonly repositoryId: string;
  readonly sessionId: string;
  readonly draftId: string;
  readonly status: string;
  readonly rounds: readonly Readonly<{
    questions: readonly Readonly<{ number: number; specialistId: string }>[];
  }>[];
  readonly recommendationIds: readonly string[];
}

export interface SpecialistContributionRegisterInput {
  readonly draft: AssembledContributionDraft;
  readonly interview: CompletedContributionInterview;
}

const labels = new Set<string>(['Recommended', 'Standard practice', 'Caution']);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function nonblank(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field} must be a nonblank string`);
  }
  return value;
}

function validateBinding(draft: Record<string, unknown>, interview: Record<string, unknown>): void {
  for (const field of ['tenantId', 'repositoryId', 'sessionId', 'draftId'] as const) {
    const draftValue = nonblank(draft[field], `draft.${field}`);
    const interviewValue = nonblank(interview[field], `interview.${field}`);
    if (draftValue !== interviewValue)
      throw new Error(`draft and interview ${field} binding mismatch`);
  }
}

/** Build an offline contributor projection from one draft and its completed interview. */
export function summarizeSpecialistEngagement(input: SpecialistContributionRegisterInput) {
  if (!record(input) || !record(input.draft) || !record(input.interview)) {
    throw new Error('input must contain a draft and interview objects');
  }
  const draft = input.draft;
  const interview = input.interview;

  // Check all scope keys before reading or combining contribution observations.
  validateBinding(draft, interview);
  if (interview.status !== 'completed') throw new Error('a completed interview is required');
  if (
    !Array.isArray(draft.recommendations) ||
    !Array.isArray(interview.rounds) ||
    !Array.isArray(interview.recommendationIds)
  ) {
    throw new Error(
      'draft recommendations, interview rounds, and recommendationIds must be arrays',
    );
  }

  const recommendations = new Map<
    string,
    { specialistId: string; label: RecommendationLabel; source?: string }
  >();
  for (const value of draft.recommendations) {
    if (!record(value)) throw new Error('each draft recommendation must be an object');
    const id = nonblank(value.id, 'recommendation.id');
    const specialistId = nonblank(value.specialistId, 'recommendation.specialistId');
    if (typeof value.label !== 'string' || !labels.has(value.label)) {
      throw new Error('recommendation.label must be Recommended, Standard practice, or Caution');
    }
    const source =
      value.source === undefined ? undefined : nonblank(value.source, 'recommendation.source');
    if (recommendations.has(id)) throw new Error('ambiguous recommendation identity');
    recommendations.set(
      id,
      source === undefined
        ? { specialistId, label: value.label as RecommendationLabel }
        : { specialistId, label: value.label as RecommendationLabel, source },
    );
  }

  const contributors = new Map<
    string,
    {
      questionNumbers: number[];
      recommendations: Array<{
        recommendationId: string;
        label: RecommendationLabel;
        source: string | null;
      }>;
    }
  >();
  const getContributor = (specialistId: string) => {
    let contributor = contributors.get(specialistId);
    if (!contributor) {
      contributor = { questionNumbers: [], recommendations: [] };
      contributors.set(specialistId, contributor);
    }
    return contributor;
  };
  const questionNumbers = new Set<number>();
  for (const round of interview.rounds) {
    if (!record(round) || !Array.isArray(round.questions))
      throw new Error('each interview round must have a questions array');
    for (const question of round.questions) {
      if (!record(question)) throw new Error('each interview question must be an object');
      const number = question.number;
      if (
        !Number.isSafeInteger(number) ||
        (number as number) <= 0 ||
        questionNumbers.has(number as number)
      ) {
        throw new Error('question numbers must be unique positive integers');
      }
      const specialistId = nonblank(question.specialistId, 'question.specialistId');
      questionNumbers.add(number as number);
      getContributor(specialistId).questionNumbers.push(number as number);
    }
  }

  const observedRecommendationIds = new Set<string>();
  for (const rawId of interview.recommendationIds) {
    const id = nonblank(rawId, 'interview.recommendationId');
    if (observedRecommendationIds.has(id))
      throw new Error('duplicate interview recommendation identity');
    observedRecommendationIds.add(id);
    const recommendation = recommendations.get(id);
    if (!recommendation)
      throw new Error('interview recommendation identity is not present in the draft');
    const evidence = {
      recommendationId: id,
      label: recommendation.label,
      source: recommendation.source ?? null,
    };
    getContributor(recommendation.specialistId).recommendations.push(evidence);
  }

  return {
    specialistCount: contributors.size,
    contributors: [...contributors].map(([specialistId, contribution]) => ({
      specialistId,
      questionNumbers: contribution.questionNumbers,
      recommendations: contribution.recommendations,
    })),
  };
}
