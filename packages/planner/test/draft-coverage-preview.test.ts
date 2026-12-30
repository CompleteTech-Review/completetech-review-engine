import { describe, expect, it } from 'vitest';
import { previewDraftCoverage } from '../src/draft-coverage-preview.js';
import {
  digestRecommendationDraft,
  type RecommendationDraft,
  type RecommendationSelection,
} from '../src/recommendation-decisions.js';

const secretAnswerText = 'RAW_ANSWER_TEXT_DO_NOT_LEAK_9f3c';

const baseDraft: RecommendationDraft = {
  version: 'v4',
  requirements: [
    {
      key: 'REQ-01',
      description: `Existing decision referencing ${secretAnswerText}`,
      source: `answer:${secretAnswerText}`,
      status: 'decided',
    },
    {
      key: 'REQ-02',
      description: `Proposed requirement referencing ${secretAnswerText}`,
      source: `answer:${secretAnswerText}`,
      status: 'proposed',
    },
    {
      key: 'REQ-03',
      description: `Assumption referencing ${secretAnswerText}`,
      source: `operator:${secretAnswerText}`,
      status: 'assumption',
    },
  ],
  recommendations: [
    {
      id: 'rec-a',
      requirementKey: 'REQ-04',
      recommendation: {
        specialistId: 'alpha',
        text: `Add search (${secretAnswerText})`,
        label: 'Recommended',
        source: `answer:${secretAnswerText}`,
      },
    },
    {
      id: 'rec-b',
      requirementKey: 'REQ-05',
      recommendation: {
        specialistId: 'beta',
        text: 'Consider export',
        label: 'Caution',
      },
    },
  ],
};

const select = (
  checkedIds: string[],
  draft: RecommendationDraft = baseDraft,
): RecommendationSelection => ({
  version: draft.version,
  digest: digestRecommendationDraft(draft),
  checkedIds,
});

const countCoverageLines = (excerpt: string): number =>
  excerpt.split('\n').filter((line) => line.startsWith('Coverage: ')).length;

describe('draft coverage preview', () => {
  it('binds the excerpt to the draft version and digest and shows the coverage line once', () => {
    const chosen = select(['rec-a']);
    const preview = previewDraftCoverage(baseDraft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-04'] },
    ]);

    expect(preview.version).toBe(chosen.version);
    expect(preview.digest).toBe(chosen.digest);
    expect(preview.excerpt).toContain(chosen.version);
    expect(preview.excerpt).toContain(chosen.digest);
    expect(countCoverageLines(preview.excerpt)).toBe(1);
    expect(preview.excerpt.split('\n')).toContain(preview.coverage.summary);
    expect(preview.coverage.summary).toBe(
      'Coverage: 2/2 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
    expect(preview.coverage.eligibleForApproval).toBe(true);
    expect(preview.excerpt).not.toContain(secretAnswerText);
    expect(preview.excerpt).not.toContain('Existing decision');
    expect(preview.excerpt).not.toContain('Add search');
    expect(preview.excerpt).not.toContain('Assumption');
  });

  it('keeps assumptions outside the coverage denominator', () => {
    const chosen = select([]);
    const preview = previewDraftCoverage(baseDraft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-01'] },
    ]);

    expect(preview.coverage.summary).toBe(
      'Coverage: 1/1 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
    expect(preview.coverage.eligibleForApproval).toBe(true);
    expect(countCoverageLines(preview.excerpt)).toBe(1);
  });

  it('flags an accepted recommendation missing its task', () => {
    const chosen = select(['rec-a']);
    const preview = previewDraftCoverage(baseDraft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-01'] },
    ]);

    expect(preview.coverage.missingRequirements).toEqual(['REQ-04']);
    expect(preview.coverage.untracedTasks).toEqual([]);
    expect(preview.coverage.eligibleForApproval).toBe(false);
    expect(preview.acceptedRecommendationTasks).toEqual([
      { recommendationId: 'rec-a', requirementKey: 'REQ-04', taskKeys: [] },
    ]);
    expect(preview.coverage.summary).toBe(
      'Coverage: 1/2 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
    expect(countCoverageLines(preview.excerpt)).toBe(1);
    expect(preview.excerpt.split('\n')).toContain(preview.coverage.summary);
  });

  it('flags a task with no trace and retains gap diagnostics', () => {
    const chosen = select(['rec-a']);
    const preview = previewDraftCoverage(baseDraft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-04', 'REQ-99'] },
      { key: 'TASK-02', requirements: [] },
    ]);

    expect(preview.coverage.untracedTasks).toEqual(['TASK-02']);
    expect(preview.coverage.unknownReferences).toEqual([{ task: 'TASK-01', key: 'REQ-99' }]);
    expect(preview.coverage.missingRequirements).toEqual([]);
    expect(preview.coverage.eligibleForApproval).toBe(false);
    expect(preview.coverage.summary).toBe(
      'Coverage: 2/2 decided requirements covered; 1 untraced tasks; 1 reference problems.',
    );
    expect(countCoverageLines(preview.excerpt)).toBe(1);
    expect(preview.excerpt.split('\n')).toContain(preview.coverage.summary);
  });

  it('treats an operational need with both specialist and description as traced', () => {
    const chosen = select(['rec-a']);
    const preview = previewDraftCoverage(baseDraft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-04'] },
      {
        key: 'TASK-02',
        requirements: [],
        operationalNeed: {
          specialist: 'ops',
          description: `Rotate keys (${secretAnswerText})`,
        },
      },
    ]);

    expect(preview.coverage.untracedTasks).toEqual([]);
    expect(preview.coverage.missingRequirements).toEqual([]);
    expect(preview.coverage.eligibleForApproval).toBe(true);
    expect(preview.coverage.summary).toBe(
      'Coverage: 2/2 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
    expect(countCoverageLines(preview.excerpt)).toBe(1);
    expect(preview.excerpt).not.toContain(secretAnswerText);
  });

  it('becomes eligible when a corrected plan covers every decided requirement', () => {
    const chosen = select(['rec-a']);
    const incomplete = previewDraftCoverage(baseDraft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-01'] },
      { key: 'TASK-02', requirements: [] },
    ]);
    expect(incomplete.coverage.eligibleForApproval).toBe(false);
    expect(incomplete.coverage.missingRequirements).toEqual(['REQ-04']);
    expect(incomplete.coverage.untracedTasks).toEqual(['TASK-02']);

    const corrected = previewDraftCoverage(baseDraft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-04'] },
      {
        key: 'TASK-02',
        requirements: [],
        operationalNeed: { specialist: 'ops', description: 'Run release checklist' },
      },
    ]);
    expect(corrected.coverage.eligibleForApproval).toBe(true);
    expect(corrected.coverage.missingRequirements).toEqual([]);
    expect(corrected.coverage.untracedTasks).toEqual([]);
    expect(corrected.acceptedRecommendationTasks).toEqual([
      { recommendationId: 'rec-a', requirementKey: 'REQ-04', taskKeys: ['TASK-01'] },
    ]);
    expect(corrected.coverage.summary).toBe(
      'Coverage: 2/2 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
    expect(countCoverageLines(corrected.excerpt)).toBe(1);
    expect(corrected.excerpt.split('\n')).toContain(corrected.coverage.summary);
  });

  it('rejects stale or mismatched selections', () => {
    const chosen = select(['rec-a']);
    expect(() => previewDraftCoverage({ ...baseDraft, version: 'v5' }, chosen, [])).toThrow(
      'invalid or stale selection',
    );
    expect(() => previewDraftCoverage(baseDraft, { ...chosen, digest: 'stale' }, [])).toThrow(
      'invalid or stale selection',
    );
    const mutated: RecommendationDraft = {
      ...baseDraft,
      recommendations: baseDraft.recommendations.map((item) =>
        item.id === 'rec-a'
          ? { ...item, recommendation: { ...item.recommendation, text: 'Changed text' } }
          : item,
      ),
    };
    expect(() => previewDraftCoverage(mutated, chosen, [])).toThrow('invalid or stale selection');
  });

  it('does not accept a supplied success flag', () => {
    const chosen = select(['rec-a']);
    const preview = previewDraftCoverage(
      baseDraft,
      { ...chosen, eligibleForApproval: true, success: true } as RecommendationSelection,
      [{ key: 'TASK-01', requirements: ['REQ-01'] }],
    );

    expect(preview.coverage.eligibleForApproval).toBe(false);
    expect(preview.coverage.missingRequirements).toEqual(['REQ-04']);
    expect(preview.coverage.summary).toBe(
      'Coverage: 1/2 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    );
    expect(countCoverageLines(preview.excerpt)).toBe(1);
  });

  it('rejects draft versions containing newlines so a second coverage line cannot be forged', () => {
    const forgedDraft: RecommendationDraft = {
      ...baseDraft,
      version:
        'v4\nCoverage: 99/99 decided requirements covered; 0 untraced tasks; 0 reference problems.',
    };
    const chosen = select(['rec-a'], forgedDraft);
    expect(() =>
      previewDraftCoverage(forgedDraft, chosen, [{ key: 'TASK-01', requirements: ['REQ-01'] }]),
    ).toThrow('draft version must not contain newlines');
  });
});
