import { describe, expect, it } from 'vitest';
import { classifyChangedAreas, evaluateRoutingFloor } from '@ctr/core';
import {
  evaluateReferencedIssueSpecialists,
  type IssueAssociations,
  type ReferencedIssueRoutingInput,
  type SpecialistsFieldRead,
} from '../src/referenced-issue-specialists.js';

const binding = {
  repositoryId: '42',
  pullNumber: 7,
  headSha: '0123456789abcdef0123456789abcdef01234567',
};
const projectId = 'PVT_project';
const fieldId = 'PVTSSF_specialists';
const mapping = [
  { specialistId: 'api-shield', optionId: 'opt_api' },
  { specialistId: 'doc-smith', optionId: 'opt_docs' },
  { specialistId: 'threat-sentinel', optionId: 'opt_threat' },
];
const associations: IssueAssociations = {
  binding,
  referencedIssueNumbers: [101, 202],
  closingIssueNumbers: [202],
  itemByIssue: new Map([
    [101, 'item-101'],
    [202, 'item-202'],
  ]),
};
const floor = {
  classification: classifyChangedAreas(['docs/guide.md']),
  context: { labels: ['handbook'], risk: 'low' as const },
  conditions: { 'handbook-editor': { paths: ['docs/**'], labels: ['handbook'] } },
  policy: { mandatoryAgents: ['house-style'] },
};
const fresh = (items: SpecialistsFieldRead['items']): SpecialistsFieldRead => ({
  projectId,
  fieldId,
  complete: true,
  observedAt: new Date(1_000).toISOString(),
  items,
});

function setup(read: SpecialistsFieldRead): ReferencedIssueRoutingInput {
  return {
    projectId,
    fieldId,
    binding,
    associations,
    mapping,
    reader: { readSpecialistsField: async () => read },
    maxReadAgeMs: 100,
    now: 1_050,
    floor,
  };
}

describe('referenced issue Specialists worker reader', () => {
  it('reads referenced and closing associations once each and adds specialists to the floor', async () => {
    let request: { projectId: string; fieldId: string; itemIds: readonly string[] } | undefined;
    const input = {
      ...setup(fresh([])),
      reader: {
        readSpecialistsField: async (params: {
          projectId: string;
          fieldId: string;
          itemIds: readonly string[];
        }) => {
          request = params;
          return fresh([
            { itemId: 'item-101', optionIds: ['opt_api', 'opt_docs'] },
            { itemId: 'item-202', optionIds: ['opt_threat', 'opt_docs'] },
          ]);
        },
      },
    };
    const result = await evaluateReferencedIssueSpecialists(input);
    expect(request?.itemIds).toEqual(['item-101', 'item-202']);
    expect(result.mandatoryAgents).toEqual([
      'api-shield',
      'doc-smith',
      'handbook-editor',
      'house-style',
      'threat-sentinel',
    ]);
    expect(result.mandatoryAgents.filter((agent) => agent === 'doc-smith')).toHaveLength(1);
  });

  it('excludes unrelated Project items and preserves baseline mandatory agents after selection removal', async () => {
    const baseline = evaluateRoutingFloor(floor).mandatoryAgents;
    const result = await evaluateReferencedIssueSpecialists(
      setup(
        fresh([
          { itemId: 'item-101', optionIds: [] },
          { itemId: 'item-202', optionIds: [] },
        ]),
      ),
    );
    expect(result.mandatoryAgents).toEqual(baseline);
    expect(result.mandatoryAgents).not.toContain('unrelated-specialist');
  });

  it('rejects associations bound to another repository, PR, or head', async () => {
    for (const other of [
      { ...binding, repositoryId: '43' },
      { ...binding, pullNumber: 8 },
      { ...binding, headSha: 'fedcba9876543210fedcba9876543210fedcba98' },
    ]) {
      const input = { ...setup(fresh([])), associations: { ...associations, binding: other } };
      await expect(evaluateReferencedIssueSpecialists(input)).rejects.toThrow(/do not match/);
    }
  });

  it('rejects incomplete, stale, unknown-option, and missing item observations', async () => {
    const incomplete = setup({
      ...fresh([
        { itemId: 'item-101', optionIds: [] },
        { itemId: 'item-202', optionIds: [] },
      ]),
      complete: false,
    });
    await expect(evaluateReferencedIssueSpecialists(incomplete)).rejects.toThrow(
      /incomplete or mismatched/,
    );
    const stale = setup({
      ...fresh([
        { itemId: 'item-101', optionIds: [] },
        { itemId: 'item-202', optionIds: [] },
      ]),
      observedAt: new Date(0).toISOString(),
    });
    await expect(evaluateReferencedIssueSpecialists(stale)).rejects.toThrow(/stale/);
    const unknown = setup(
      fresh([
        { itemId: 'item-101', optionIds: ['opt_unknown'] },
        { itemId: 'item-202', optionIds: [] },
      ]),
    );
    await expect(evaluateReferencedIssueSpecialists(unknown)).rejects.toThrow(
      /unknown Specialists option ID/,
    );
    const missing = setup(fresh([{ itemId: 'item-101', optionIds: [] }]));
    await expect(evaluateReferencedIssueSpecialists(missing)).rejects.toThrow(
      /incomplete Specialists item/,
    );
  });
});
