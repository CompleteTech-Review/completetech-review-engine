import { describe, expect, it } from 'vitest';
import {
  applyRecommendationDecisions,
  digestRecommendationDraft,
  type RecommendationDraft,
} from '../src/recommendation-decisions.js';
import {
  reviseRecommendationIdentities,
  type RecommendationIdentityHistory,
} from '../src/recommendation-revision-identity.js';

const rec = (specialistId: string, text: string, source?: string) => ({
  specialistId,
  text,
  label: 'Recommended' as const,
  ...(source === undefined ? {} : { source }),
});
const emptyHistory: RecommendationIdentityHistory = {
  recommendations: [],
  reservedRequirementKeys: [],
};
const revise = (
  version: string,
  recommendations: ReturnType<typeof rec>[],
  history = emptyHistory,
  requirements: RecommendationDraft['requirements'] = [],
) => reviseRecommendationIdentities({ version, requirements, recommendations }, history);

describe('recommendation revision identities', () => {
  it('preserves IDs and keys across removal, reappearance, and reorder', () => {
    const first = revise('v1', [rec('alpha', 'A'), rec('beta', 'B')]);
    const removed = revise('v2', [rec('beta', 'B')], first.history);
    const returned = revise('v3', [rec('beta', 'B'), rec('alpha', 'A')], removed.history);
    expect(
      returned.draft.recommendations.map(({ id, requirementKey }) => [id, requirementKey]),
    ).toEqual([
      ['rec-2', 'REQ-02'],
      ['rec-1', 'REQ-01'],
    ]);
  });

  it('gives equal text from different specialists separate identities and allocates new contributions', () => {
    const first = revise('v1', [rec('alpha', 'Same'), rec('beta', 'Same')]);
    const next = revise(
      'v2',
      [rec('beta', 'Same'), rec('gamma', 'New'), rec('alpha', 'Same')],
      first.history,
    );
    expect(
      next.draft.recommendations.map(({ id, requirementKey }) => [id, requirementKey]),
    ).toEqual([
      ['rec-2', 'REQ-02'],
      ['rec-3', 'REQ-03'],
      ['rec-1', 'REQ-01'],
    ]);
  });

  it('treats a changed source as a new contribution and keeps the removed key reserved', () => {
    const first = revise('v1', [rec('alpha', 'A', 'source-1')]);
    const changed = revise('v2', [rec('alpha', 'A', 'source-2')], first.history);
    expect(changed.draft.recommendations[0]).toMatchObject({
      id: 'rec-2',
      requirementKey: 'REQ-02',
    });
    const returned = revise('v3', [rec('alpha', 'A', 'source-1')], changed.history);
    expect(returned.draft.recommendations[0]).toMatchObject({
      id: 'rec-1',
      requirementKey: 'REQ-01',
    });
  });

  it('rejects duplicate historical identities and collisions with regular requirements', () => {
    const duplicate: RecommendationIdentityHistory = {
      recommendations: [
        { ...rec('alpha', 'A'), id: 'rec-1', requirementKey: 'REQ-01' },
        { ...rec('alpha', 'A'), id: 'rec-2', requirementKey: 'REQ-02' },
      ],
      reservedRequirementKeys: ['REQ-01', 'REQ-02'],
    };
    expect(() => revise('v2', [], duplicate)).toThrow('invalid or repeated recommendation history');

    const original = revise('v1', [rec('alpha', 'A')]);
    expect(() =>
      revise('v2', [], original.history, [
        { key: 'REQ-01', description: 'regular', source: 'answer', status: 'decided' },
      ]),
    ).toThrow('requirement key is reserved for a recommendation');
  });

  it('requires a fresh selection bound to the revised draft digest before deciding', () => {
    const prior = revise('v1', [rec('alpha', 'A')]);
    const next = revise('v2', [rec('alpha', 'A'), rec('beta', 'B')], prior.history);
    const staleSelection = {
      version: prior.draft.version,
      digest: digestRecommendationDraft(prior.draft),
      checkedIds: ['rec-1'],
    };
    expect(() => applyRecommendationDecisions(next.draft, staleSelection)).toThrow(
      'invalid or stale selection',
    );
    const freshSelection = {
      version: next.draft.version,
      digest: digestRecommendationDraft(next.draft),
      checkedIds: ['rec-1'],
    };
    expect(
      applyRecommendationDecisions(next.draft, freshSelection).requirements.map(
        ({ status }) => status,
      ),
    ).toEqual(['decided', 'proposed']);
  });
});
