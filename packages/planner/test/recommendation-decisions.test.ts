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

  it('snapshots existing metadata and modeled getters once with an empty selection', () => {
    let reads = 0;
    let provenance = 'interview';
    const attribution = Symbol('attribution');
    const existing = {
      ...draft.requirements[0]!,
      get description() {
        return ++reads === 1 ? 'Existing' : 'Changed';
      },
      get provenance() {
        return provenance;
      },
      [attribution]: 'alpha',
    };
    Object.defineProperty(existing, 'revision', { value: 3 });
    const input = { ...draft, requirements: [existing] };
    const [copy] = applyRecommendationDecisions(input, choice([])).requirements;
    provenance = 'changed';
    expect(copy === existing).toBe(false);
    expect(reads).toBe(1);
    expect(copy).toEqual({
      ...draft.requirements[0]!,
      provenance: 'interview',
      [attribution]: 'alpha',
    });
    expect(copy).toHaveProperty('revision', 3);
    expect(Object.keys(copy!)).not.toContain('revision');
  });

  it('uses the checked IDs that passed array validation', () => {
    let reads = 0;
    const result = applyRecommendationDecisions(draft, {
      ...choice([]),
      get checkedIds() {
        return ++reads === 1 ? [] : ['rec-a'];
      },
    });
    expect(result.acceptedKeysNeedingCoverage).toEqual([]);
    expect(reads).toBe(1);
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

  it('uses one validated snapshot for the digest, selection and output, including inherited getters', () => {
    let reads = 0;
    class Recommendation {
      get specialistId() {
        return 'alpha';
      }
      get text() {
        reads++;
        return reads <= 2 ? 'Same text' : 'Changed';
      }
      get label() {
        return 'Recommended' as const;
      }
      get source() {
        return 'source-a';
      }
    }
    const input: RecommendationDraft = {
      ...draft,
      recommendations: [
        { ...draft.recommendations[0]!, recommendation: new Recommendation() },
        draft.recommendations[1]!,
      ],
    };
    const result = applyRecommendationDecisions(input, choice(['rec-a']));
    expect(reads).toBe(1);
    expect(result.requirements[1]).toEqual({
      key: 'REQ-02',
      description: 'Same text',
      status: 'decided',
      recommendationId: 'rec-a',
      recommendation: {
        specialistId: 'alpha',
        text: 'Same text',
        label: 'Recommended',
        source: 'source-a',
      },
    });
  });

  it('rejects sparse requirements', () => {
    const input = { ...draft, requirements: new Array(1), recommendations: [] };
    expect(() => digestRecommendationDraft(input)).toThrow('invalid or repeated requirement');
    expect(() => applyRecommendationDecisions(input, choice([]))).toThrow(
      'invalid or repeated requirement',
    );
  });

  it('rejects sparse recommendations', () => {
    const input = { ...draft, recommendations: new Array(1) };
    expect(() => digestRecommendationDraft(input)).toThrow('invalid or repeated recommendation');
    expect(() => applyRecommendationDecisions(input, choice([]))).toThrow(
      'invalid or repeated recommendation',
    );
  });
});
