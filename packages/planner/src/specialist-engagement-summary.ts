/** A recommendation actually made for this draft, with its original attribution. */
export interface DraftRecommendation {
  readonly specialistId: string;
  readonly text: string;
  readonly label: 'Recommended' | 'Standard practice' | 'Caution';
  readonly source?: string;
}

export interface SpecialistEngagementSummaryInput {
  readonly rounds: readonly Readonly<{
    questions: readonly Readonly<{ specialistId: string }>[];
  }>[];
  readonly recommendations: readonly DraftRecommendation[];
}

/** Summarize supplied contributions without selecting or validating specialists. */
export function summarizeSpecialistEngagement(input: SpecialistEngagementSummaryInput) {
  const specialists = new Set<string>();
  for (const round of input.rounds) {
    for (const question of round.questions) specialists.add(question.specialistId);
  }
  for (const recommendation of input.recommendations) specialists.add(recommendation.specialistId);
  return {
    specialistCount: specialists.size,
    specialistIds: [...specialists],
    recommendations: input.recommendations.map((recommendation) => ({ ...recommendation })),
  };
}
