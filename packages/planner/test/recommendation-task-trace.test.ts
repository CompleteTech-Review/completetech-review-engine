import { describe, expect, it } from 'vitest';
import {
  digestRecommendationDraft,
  type RecommendationDraft,
} from '../src/recommendation-decisions.js';
import { projectRecommendationTaskTrace } from '../src/recommendation-task-trace.js';

const draft: RecommendationDraft = {
  version: 'v4',
  requirements: [
    { key: 'REQ-01', description: 'Existing decision', source: 'answer', status: 'decided' },
    { key: 'REQ-02', description: 'Unresolved existing', source: 'answer', status: 'proposed' },
    { key: 'REQ-03', description: 'Assumption', source: 'operator', status: 'assumption' },
  ],
  recommendations: [
    {
      id: 'rec-a',
      requirementKey: 'REQ-04',
      recommendation: { specialistId: 'alpha', text: 'Add search', label: 'Recommended' },
    },
    {
      id: 'rec-b',
      requirementKey: 'REQ-05',
      recommendation: { specialistId: 'beta', text: 'Add filters', label: 'Standard practice' },
    },
    {
      id: 'rec-c',
      requirementKey: 'REQ-06',
      recommendation: { specialistId: 'gamma', text: 'Consider export', label: 'Caution' },
    },
  ],
};
const selection = (checkedIds: string[]) => ({
  version: draft.version,
  digest: digestRecommendationDraft(draft),
  checkedIds,
});

describe('recommendation task trace', () => {
  it('projects mixed decisions and traces each accepted recommendation through candidate tasks', () => {
    const chosen = selection(['rec-a', 'rec-b']);
    const result = projectRecommendationTaskTrace(draft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-04', 'REQ-05'] },
      { key: 'TASK-02', requirements: ['REQ-02', 'REQ-05'] },
    ]);

    expect(result.version).toBe(chosen.version);
    expect(result.digest).toBe(chosen.digest);
    expect(result.requirements.map(({ key, status }) => [key, status])).toEqual([
      ['REQ-01', 'decided'],
      ['REQ-02', 'proposed'],
      ['REQ-04', 'decided'],
      ['REQ-05', 'decided'],
      ['REQ-06', 'proposed'],
    ]);
    expect(result.assumptions).toEqual([draft.requirements[2]]);
    expect(result.coverage.missingRequirements).toEqual([]);
    expect(result.acceptedRecommendationTasks).toEqual([
      { recommendationId: 'rec-a', requirementKey: 'REQ-04', taskKeys: ['TASK-01'] },
      { recommendationId: 'rec-b', requirementKey: 'REQ-05', taskKeys: ['TASK-01', 'TASK-02'] },
    ]);
  });

  it('keeps a decided recommendation missing when only an operational task exists', () => {
    const result = projectRecommendationTaskTrace(draft, selection(['rec-a']), [
      {
        key: 'TASK-01',
        requirements: ['REQ-01'],
        operationalNeed: { specialist: 'ops', description: 'Run deployment' },
      },
    ]);
    expect(result.coverage.missingRequirements).toEqual(['REQ-04']);
    expect(result.acceptedRecommendationTasks).toEqual([
      { recommendationId: 'rec-a', requirementKey: 'REQ-04', taskKeys: [] },
    ]);
    expect(result.coverage.untracedTasks).toEqual([]);
  });

  it('keeps proposed references visible without requiring their coverage', () => {
    const result = projectRecommendationTaskTrace(draft, selection([]), [
      { key: 'TASK-01', requirements: ['REQ-06'] },
    ]);
    expect(result.requirements.find(({ key }) => key === 'REQ-06')?.status).toBe('proposed');
    expect(result.coverage.missingRequirements).toEqual(['REQ-01']);
    expect(result.coverage.untracedTasks).toEqual([]);
    expect(result.acceptedRecommendationTasks).toEqual([]);
  });

  it('rejects a stale selection against the actual draft', () => {
    const chosen = selection(['rec-a']);
    expect(() => projectRecommendationTaskTrace({ ...draft, version: 'v5' }, chosen, [])).toThrow(
      'invalid or stale selection',
    );
    expect(() => projectRecommendationTaskTrace(draft, { ...chosen, digest: 'stale' }, [])).toThrow(
      'invalid or stale selection',
    );
  });

  it('preserves unknown task references and untraced task diagnostics, then accepts a corrected candidate', () => {
    const chosen = selection(['rec-a']);
    const invalid = projectRecommendationTaskTrace(draft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-04', 'REQ-99'] },
      { key: 'TASK-02', requirements: [] },
    ]);
    expect(invalid.coverage.unknownReferences).toEqual([{ task: 'TASK-01', key: 'REQ-99' }]);
    expect(invalid.coverage.untracedTasks).toEqual(['TASK-02']);
    expect(invalid.coverage.missingRequirements).toEqual(['REQ-01']);
    const corrected = projectRecommendationTaskTrace(draft, chosen, [
      { key: 'TASK-01', requirements: ['REQ-01', 'REQ-04'] },
    ]);
    expect(corrected.coverage.eligibleForApproval).toBe(true);
    expect(corrected.acceptedRecommendationTasks[0]?.taskKeys).toEqual(['TASK-01']);
  });
});
