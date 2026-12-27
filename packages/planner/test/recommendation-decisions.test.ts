import { describe, expect, it } from 'vitest';
import {
  applyRecommendationDecisions,
  digestRecommendationDraft,
  type RecommendationDraft,
} from '../src/recommendation-decisions.js';

const draft: RecommendationDraft = {
  version: 'v1',
  requirements: [{ key: 'REQ-01', description: 'Existing', source: 'answer', status: 'decided' }],
  recommendations: [
    {
      id: 'rec-a',
      requirementKey: 'REQ-02',
      recommendation: {
        specialistId: 'alpha',
        text: 'Same text',
        label: 'Recommended',
        source: 'source-a',
      },
    },
    {
      id: 'rec-b',
      requirementKey: 'REQ-03',
      recommendation: { specialistId: 'beta', text: 'Same text', label: 'Caution' },
    },
  ],
};
const choice = (checkedIds: string[]) => ({
  version: draft.version,
  digest: digestRecommendationDraft(draft),
  checkedIds,
});

describe('recommendation decisions', () => {
  it('retains every unchecked recommendation as proposed and preserves the draft', () => {
    const input = structuredClone(draft);
    const result = applyRecommendationDecisions(input, choice([]));
    expect(input).toEqual(draft);
    expect(result.requirements).toEqual([
      draft.requirements[0],
      {
        key: 'REQ-02',
        description: 'Same text',
        status: 'proposed',
        recommendationId: 'rec-a',
        recommendation: draft.recommendations[0]!.recommendation,
      },
      {
        key: 'REQ-03',
        description: 'Same text',
        status: 'proposed',
        recommendationId: 'rec-b',
        recommendation: draft.recommendations[1]!.recommendation,
      },
    ]);
    expect(result.acceptedKeysNeedingCoverage).toEqual([]);
    const candidate = result.requirements[1]!;
    expect('recommendation' in candidate && candidate.recommendation).not.toBe(
      input.recommendations[0]!.recommendation,
    );
  });

  it('selects by stable identity even when specialists use identical text and replays deterministically', () => {
    const selection = choice(['rec-b']);
    const result = applyRecommendationDecisions(draft, selection);
    expect(result.requirements.map((r) => r.status)).toEqual(['decided', 'proposed', 'decided']);
    expect(result.acceptedKeysNeedingCoverage).toEqual(['REQ-03']);
    expect(applyRecommendationDecisions(structuredClone(draft), selection)).toEqual(result);
  });

  it('rejects stale versions, modified drafts, unknown and duplicate selections without mutation', () => {
    const before = structuredClone(draft);
    const selected = choice(['rec-a']);
    expect(() => applyRecommendationDecisions(draft, { ...selected, version: 'v0' })).toThrow();
    expect(() =>
      applyRecommendationDecisions(
        { ...draft, recommendations: [...draft.recommendations].reverse() },
        selected,
      ),
    ).toThrow();
    expect(() => applyRecommendationDecisions(draft, choice(['missing']))).toThrow();
    expect(() => applyRecommendationDecisions(draft, choice(['rec-a', 'rec-a']))).toThrow();
    expect(draft).toEqual(before);
  });

  it('rejects ambiguous identities, requirement keys, and invalid choices', () => {
    expect(() =>
      digestRecommendationDraft({
        ...draft,
        recommendations: [draft.recommendations[0]!, draft.recommendations[0]!],
      }),
    ).toThrow();
    expect(() =>
      digestRecommendationDraft({
        ...draft,
        recommendations: [{ ...draft.recommendations[0]!, requirementKey: 'REQ-01' }],
      }),
    ).toThrow();
    expect(() =>
      applyRecommendationDecisions(draft, { ...choice([]), checkedIds: [''] }),
    ).toThrow();
  });
});
