import { describe, expect, it } from 'vitest';
import {
  bindRecommendationChecklistEdit,
  renderRecommendationChecklist,
} from '../src/recommendation-checkbox-binding.js';
import type { RecommendationDraft } from '../src/recommendation-decisions.js';

const draft: RecommendationDraft = {
  version: 'v1',
  requirements: [],
  recommendations: [
    {
      id: 'rec-a',
      requirementKey: 'REQ-01',
      recommendation: {
        specialistId: 'alpha',
        text: 'Same text\nsecond line with **Markdown**',
        label: 'Recommended',
        source: 'source-a',
      },
    },
    {
      id: 'rec-b',
      requirementKey: 'REQ-02',
      recommendation: { specialistId: 'beta', text: 'Same text', label: 'Caution' },
    },
  ],
};

describe('recommendation checkbox binding', () => {
  it('renders stable IDs, labels, specialists and supplied sources', () => {
    const checklist = renderRecommendationChecklist(draft);
    expect(checklist.markdown).toContain(
      '"id":"rec-a","specialist":"alpha","label":"Recommended","source":"source-a"',
    );
    expect(checklist.markdown).toContain('"id":"rec-b","specialist":"beta","label":"Caution"');
    expect(checklist.markdown).toContain('  | second line with **Markdown**');
    expect(checklist.digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('accepts multiple checkbox changes and decides only checked items with attribution', () => {
    const original = renderRecommendationChecklist(draft).markdown;
    const edited = original.replace('- [ ] {"id":"rec-a"', '- [x] {"id":"rec-a"');
    const result = bindRecommendationChecklistEdit(draft, original, edited);
    expect(result.selection.checkedIds).toEqual(['rec-a']);
    expect(result.result.requirements.map(({ status }) => status)).toEqual(['decided', 'proposed']);
    expect(result.result.requirements[0]).toMatchObject({
      description: 'Same text\nsecond line with **Markdown**',
      recommendation: { specialistId: 'alpha', label: 'Recommended', source: 'source-a' },
    });
    expect(result.result.requirements[1]).toMatchObject({
      recommendation: { specialistId: 'beta', label: 'Caution' },
    });
  });

  it('supports multiple selections and leaves unchecked entries proposed', () => {
    const original = renderRecommendationChecklist(draft).markdown;
    const edited = original
      .replace('- [ ] {"id":"rec-a"', '- [X] {"id":"rec-a"')
      .replace('- [ ] {"id":"rec-b"', '- [x] {"id":"rec-b"');
    const result = bindRecommendationChecklistEdit(draft, original, edited);
    expect(result.selection.checkedIds).toEqual(['rec-a', 'rec-b']);
    expect(result.result.requirements.map(({ status }) => status)).toEqual(['decided', 'decided']);
  });

  it('rejects changed labels, reordered or inserted rows, stale digests and non-checkbox edits', () => {
    const original = renderRecommendationChecklist(draft).markdown;
    const checked = original.replace('- [ ] {"id":"rec-a"', '- [x] {"id":"rec-a"');
    const changedLabel: RecommendationDraft = {
      ...draft,
      recommendations: [
        {
          ...draft.recommendations[0]!,
          recommendation: { ...draft.recommendations[0]!.recommendation, label: 'Caution' },
        },
        draft.recommendations[1]!,
      ],
    };
    expect(() => bindRecommendationChecklistEdit(changedLabel, original, checked)).toThrow();
    expect(() =>
      bindRecommendationChecklistEdit(draft, original, checked.replace('v1', 'v2')),
    ).toThrow();
    expect(() =>
      bindRecommendationChecklistEdit(draft, original, `${checked}\n- [ ] inserted`),
    ).toThrow();
    const reordered: RecommendationDraft = {
      ...draft,
      recommendations: [...draft.recommendations].reverse(),
    };
    expect(() => bindRecommendationChecklistEdit(reordered, original, checked)).toThrow();
    expect(() =>
      bindRecommendationChecklistEdit(draft, original, original.replace('source-a', 'source-b')),
    ).toThrow();
  });

  it('rejects stale originals, invalid marker edits and oversized checklists', () => {
    const original = renderRecommendationChecklist(draft).markdown;
    expect(() => bindRecommendationChecklistEdit(draft, `${original} `, original)).toThrow();
    expect(() =>
      bindRecommendationChecklistEdit(draft, original, original.replace('[ ]', '[?]')),
    ).toThrow();
    expect(() =>
      renderRecommendationChecklist({ ...draft, version: 'v'.repeat(70_000) }),
    ).toThrow();
  });
});
