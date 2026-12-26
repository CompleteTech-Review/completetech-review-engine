const RECOMMENDATION_LABELS = new Set<string>(['Recommended', 'Standard practice', 'Caution']);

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireNonblankString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field} must be a nonblank string`);
  }
  return value;
}

function requireRecommendationLabel(value: unknown): DraftRecommendation['label'] {
  if (typeof value !== 'string' || !RECOMMENDATION_LABELS.has(value)) {
    throw new Error('recommendation.label must be Recommended, Standard practice, or Caution');
  }
  return value as DraftRecommendation['label'];
}

/**
 * Summarize supplied contributions after validating input shape and required fields,
 * without selecting specialists or verifying external registry identity.
 */
export function summarizeSpecialistEngagement(input: SpecialistEngagementSummaryInput) {
  if (!isRecord(input)) {
    throw new Error('input must be an object');
  }
  const { rounds, recommendations: inputRecommendations } = input;
  if (!Array.isArray(rounds)) {
    throw new Error('input.rounds must be an array');
  }
  if (!Array.isArray(inputRecommendations)) {
    throw new Error('input.recommendations must be an array');
  }

  const specialists = new Set<string>();
  for (const round of rounds) {
    if (!isRecord(round)) {
      throw new Error('Each round must be an object');
    }
    const { questions } = round;
    if (!Array.isArray(questions)) {
      throw new Error('Each round must have a questions array');
    }
    for (const question of questions) {
      if (!isRecord(question)) {
        throw new Error('Each question must be an object');
      }
      specialists.add(requireNonblankString(question.specialistId, 'question.specialistId'));
    }
  }

  const recommendations: DraftRecommendation[] = [];
  for (const recommendation of inputRecommendations) {
    if (!isRecord(recommendation)) {
      throw new Error('Each recommendation must be an object');
    }
    const specialistId = requireNonblankString(
      recommendation.specialistId,
      'recommendation.specialistId',
    );
    const text = requireNonblankString(recommendation.text, 'recommendation.text');
    const label = requireRecommendationLabel(recommendation.label);
    const rawSource: unknown = recommendation.source;
    const copy: DraftRecommendation =
      rawSource === undefined
        ? { specialistId, text, label }
        : {
            specialistId,
            text,
            label,
            source: requireNonblankString(rawSource, 'recommendation.source'),
          };
    specialists.add(specialistId);
    recommendations.push(copy);
  }

  return {
    specialistCount: specialists.size,
    specialistIds: [...specialists],
    recommendations,
  };
}
