import { describe, expect, it } from 'vitest';
import { summarizeSpecialistEngagement } from '../src/specialist-engagement-summary.js';

describe('specialist engagement summary', () => {
  it('counts only question and recommendation contributors once across rounds', () => {
    const input = {
      engagements: [{ specialistId: 'candidate-only', reason: 'invited' }],
      rounds: [
        { questions: [{ specialistId: 'race-watch' }, { specialistId: 'test-pilot' }] },
        { questions: [{ specialistId: 'race-watch' }] },
      ],
      recommendations: [
        { specialistId: 'race-watch', text: 'Retry safely', label: 'Recommended' as const },
        {
          specialistId: 'api-shield',
          text: 'Document API',
          label: 'Standard practice' as const,
          source: 'A supplied standard',
        },
        { specialistId: 'api-shield', text: 'Check inputs', label: 'Caution' as const },
      ],
    };
    const before = structuredClone(input);
    expect(summarizeSpecialistEngagement(input)).toEqual({
      specialistCount: 3,
      specialistIds: ['race-watch', 'test-pilot', 'api-shield'],
      recommendations: input.recommendations,
    });
    expect(input).toEqual(before);
  });

  it('returns an empty summary for no contributions and preserves recommendation order', () => {
    expect(summarizeSpecialistEngagement({ rounds: [], recommendations: [] })).toEqual({
      specialistCount: 0,
      specialistIds: [],
      recommendations: [],
    });
    const recommendations = [
      { specialistId: 'z', text: 'First', label: 'Standard practice' as const },
      { specialistId: 'a', text: 'Second', label: 'Recommended' as const, source: 'Reference' },
      { specialistId: 'z', text: 'Third', label: 'Recommended' as const },
    ];
    const result = summarizeSpecialistEngagement({ rounds: [], recommendations });
    expect(result.specialistIds).toEqual(['z', 'a']);
    expect(result.recommendations).toEqual(recommendations);
    expect(result.recommendations).not.toBe(recommendations);
  });
});
