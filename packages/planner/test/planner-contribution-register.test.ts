import { describe, expect, it } from 'vitest';
import { summarizeSpecialistEngagement } from '../src/planner-contribution-register.js';

const draft = {
  tenantId: 'tenant-a',
  repositoryId: 'repo-a',
  sessionId: 'session-a',
  draftId: 'draft-a',
  recommendations: [
    { id: 'rec-a', specialistId: 'alpha', label: 'Recommended' as const, source: 'Guide A' },
    { id: 'rec-b', specialistId: 'beta', label: 'Standard practice' as const },
    { id: 'rec-c', specialistId: 'alpha', label: 'Caution' as const, source: 'Guide C' },
  ],
};
const interview = {
  tenantId: 'tenant-a',
  repositoryId: 'repo-a',
  sessionId: 'session-a',
  draftId: 'draft-a',
  status: 'completed' as const,
  rounds: [
    {
      questions: [
        { number: 2, specialistId: 'alpha' },
        { number: 3, specialistId: 'gamma' },
      ],
    },
    { questions: [{ number: 7, specialistId: 'alpha' }] },
  ],
  recommendationIds: ['rec-a', 'rec-b', 'rec-c'],
};

describe('planner contribution register', () => {
  it('binds completed interview contributions to a draft and projects their evidence', () => {
    expect(summarizeSpecialistEngagement({ draft, interview })).toEqual({
      specialistCount: 3,
      contributors: [
        {
          specialistId: 'alpha',
          questionNumbers: [2, 7],
          recommendations: [
            { recommendationId: 'rec-a', label: 'Recommended', source: 'Guide A' },
            { recommendationId: 'rec-c', label: 'Caution', source: 'Guide C' },
          ],
        },
        { specialistId: 'gamma', questionNumbers: [3], recommendations: [] },
        {
          specialistId: 'beta',
          questionNumbers: [],
          recommendations: [
            { recommendationId: 'rec-b', label: 'Standard practice', source: null },
          ],
        },
      ],
    });
  });

  it('counts recommendation only contributors and keeps a missing source explicit', () => {
    const result = summarizeSpecialistEngagement({
      draft: { ...draft, recommendations: [draft.recommendations[1]!] },
      interview: { ...interview, rounds: [], recommendationIds: ['rec-b'] },
    });
    expect(result).toEqual({
      specialistCount: 1,
      contributors: [
        {
          specialistId: 'beta',
          questionNumbers: [],
          recommendations: [
            { recommendationId: 'rec-b', label: 'Standard practice', source: null },
          ],
        },
      ],
    });
    expect(result.contributors[0]!.recommendations[0]!.source).toBeNull();
  });

  it('rejects duplicate recommendation identities with conflicting labels', () => {
    expect(() =>
      summarizeSpecialistEngagement({
        draft: {
          ...draft,
          recommendations: [
            draft.recommendations[0]!,
            { ...draft.recommendations[0]!, label: 'Caution' },
          ],
        },
        interview,
      }),
    ).toThrow(/ambiguous recommendation identity/);
  });

  it.each(['tenantId', 'repositoryId', 'sessionId', 'draftId'] as const)(
    'rejects a mismatched %s binding before combining contributions',
    (field) => {
      const mismatch = { ...interview, [field]: `other-${field}` };
      expect(() => summarizeSpecialistEngagement({ draft, interview: mismatch })).toThrow(
        /binding mismatch/,
      );
    },
  );

  it('requires completion and rejects an interview bound to an older draft recommendation set', () => {
    expect(() =>
      summarizeSpecialistEngagement({
        draft,
        interview: { ...interview, status: 'open' },
      }),
    ).toThrow(/completed interview/);
    const nextDraft = {
      ...draft,
      draftId: 'draft-b',
      recommendations: [draft.recommendations[1]!],
    };
    expect(() => summarizeSpecialistEngagement({ draft: nextDraft, interview })).toThrow(
      /binding mismatch/,
    );
    expect(() =>
      summarizeSpecialistEngagement({
        draft: { ...draft, recommendations: [draft.recommendations[0]!] },
        interview: { ...interview, recommendationIds: ['rec-a', 'rec-b'] },
      }),
    ).toThrow(/not present in the draft/);
  });
});
