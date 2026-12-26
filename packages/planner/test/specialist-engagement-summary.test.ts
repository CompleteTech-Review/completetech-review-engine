import { describe, expect, it } from 'vitest';
import {
  summarizeSpecialistEngagement,
  type DraftRecommendation,
  type SpecialistEngagementSummaryInput,
} from '../src/specialist-engagement-summary.js';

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
    expect(result.recommendations[0]).not.toBe(recommendations[0]);
  });

  it('omits source when explicitly undefined at runtime without inventing a value', () => {
    const recommendation = {
      specialistId: 'race-watch',
      text: 'Guard shared state',
      label: 'Caution',
      source: undefined,
    } as unknown as DraftRecommendation;
    const result = summarizeSpecialistEngagement({
      rounds: [],
      recommendations: [recommendation],
    });
    expect(result).toEqual({
      specialistCount: 1,
      specialistIds: ['race-watch'],
      recommendations: [
        { specialistId: 'race-watch', text: 'Guard shared state', label: 'Caution' },
      ],
    });
    expect('source' in result.recommendations[0]!).toBe(false);
  });

  it('rejects blank or non-string specialistId values on questions and recommendations', () => {
    expect(() =>
      summarizeSpecialistEngagement({
        rounds: [{ questions: [{ specialistId: '' }, { specialistId: '   ' }] }],
        recommendations: [{ specialistId: ' ', text: '   ', label: 'Recommended', source: '   ' }],
      }),
    ).toThrow();

    for (const invalidId of ['', ' ', '   ', '\t\n', undefined, null, 123, {}, []]) {
      expect(() =>
        summarizeSpecialistEngagement({
          rounds: [{ questions: [{ specialistId: invalidId as string }] }],
          recommendations: [],
        }),
      ).toThrow();
      expect(() =>
        summarizeSpecialistEngagement({
          rounds: [],
          recommendations: [
            {
              specialistId: invalidId as string,
              text: 'Valid text',
              label: 'Recommended',
            },
          ],
        }),
      ).toThrow();
    }
  });

  it('rejects blank or non-string recommendation text and provided source values', () => {
    for (const invalidText of ['', ' ', '   ', '\t\n', undefined, null, 123, {}, []]) {
      expect(() =>
        summarizeSpecialistEngagement({
          rounds: [],
          recommendations: [
            {
              specialistId: 'api-shield',
              text: invalidText as string,
              label: 'Standard practice',
            },
          ],
        }),
      ).toThrow();
    }

    for (const invalidSource of ['', ' ', '   ', '\t\n', null, 123, {}, []]) {
      expect(() =>
        summarizeSpecialistEngagement({
          rounds: [],
          recommendations: [
            {
              specialistId: 'api-shield',
              text: 'Document API',
              label: 'Standard practice',
              source: invalidSource as string,
            },
          ],
        }),
      ).toThrow();
    }
  });

  it('rejects runtime recommendation labels outside the documented set', () => {
    for (const invalidLabel of [
      '',
      '   ',
      'recommended',
      'Standard Practice',
      'CAUTION',
      ' Recommended ',
      'Advisory',
      'toString',
      'constructor',
      undefined,
      null,
      42,
      ['Recommended'],
    ]) {
      expect(() =>
        summarizeSpecialistEngagement({
          rounds: [],
          recommendations: [
            {
              specialistId: 'api-shield',
              text: 'Document API',
              label: invalidLabel as DraftRecommendation['label'],
            },
          ],
        }),
      ).toThrow();
    }
  });

  it('rejects malformed input containers and reads recommendation fields once', () => {
    for (const invalidInput of [
      null,
      undefined,
      'invalid',
      [],
      { rounds: null, recommendations: [] },
      { rounds: [], recommendations: null },
      { rounds: [null], recommendations: [] },
      { rounds: [{ questions: null }], recommendations: [] },
      { rounds: [{ questions: [null] }], recommendations: [] },
      { rounds: [], recommendations: [null] },
    ]) {
      expect(() =>
        summarizeSpecialistEngagement(invalidInput as unknown as SpecialistEngagementSummaryInput),
      ).toThrow();
    }

    let reads = 0;
    const recommendation: DraftRecommendation = {
      get specialistId() {
        reads += 1;
        return reads === 1 ? 'race-watch' : '   ';
      },
      text: 'Retry safely',
      label: 'Recommended',
    };
    const result = summarizeSpecialistEngagement({ rounds: [], recommendations: [recommendation] });
    expect(reads).toBe(1);
    expect(result).toEqual({
      specialistCount: 1,
      specialistIds: ['race-watch'],
      recommendations: [{ specialistId: 'race-watch', text: 'Retry safely', label: 'Recommended' }],
    });
  });
});
