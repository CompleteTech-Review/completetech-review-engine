import { describe, expect, it } from 'vitest';
import { classifyChangedAreas, evaluateRoutingFloor, type RoutingFloorInput } from '@ctr/core';
import {
  proposeSpecialistsFieldValues,
  type ProjectInventory,
  type SpecialistsFieldInput,
  type SpecialistsFieldProposal,
} from '@ctr/planner';

const PROJECT_ID = 'PVT_synthetic_project';
const FIELD_ID = 'PVTSSF_synthetic_specialists';
const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567';
const STALE_HEAD_SHA = 'fedcba9876543210fedcba9876543210fedcba98';

const reviewScope = {
  repositoryId: '42',
  pullNumber: 7,
  headSha: HEAD_SHA,
};

const inventory: ProjectInventory = {
  projectId: PROJECT_ID,
  complete: true,
  views: [],
  fields: [
    {
      name: 'Specialists',
      type: 'multi_select',
      id: FIELD_ID,
      options: [
        { name: 'API Shield', id: 'opt_api_shield' },
        { name: 'Data Guard', id: 'opt_data_guard' },
        { name: 'Doc Smith', id: 'opt_doc_smith' },
        { name: 'Threat Sentinel', id: 'opt_threat_sentinel' },
      ],
    },
  ],
};

const trustedMapping = [
  { specialistId: 'api-shield', optionId: 'opt_api_shield' },
  { specialistId: 'data-guard', optionId: 'opt_data_guard' },
  { specialistId: 'doc-smith', optionId: 'opt_doc_smith' },
  { specialistId: 'threat-sentinel', optionId: 'opt_threat_sentinel' },
] as const;

const approvedInput: SpecialistsFieldInput = {
  projectId: PROJECT_ID,
  itemIds: ['item-101', 'item-202'],
  assignments: [
    { itemId: 'item-101', specialistIds: ['threat-sentinel', 'api-shield', 'doc-smith'] },
    { itemId: 'item-202', specialistIds: ['data-guard'] },
  ],
  mapping: trustedMapping,
};

type InMemoryFieldStore = Map<string, Map<string, readonly string[]>>;

function applyProposals(
  store: InMemoryFieldStore,
  proposals: readonly SpecialistsFieldProposal[],
): void {
  for (const proposal of proposals) {
    let fields = store.get(proposal.itemId);
    if (!fields) {
      fields = new Map();
      store.set(proposal.itemId, fields);
    }
    fields.set(proposal.fieldId, [...proposal.optionIds]);
  }
}

function readClosingIssueObservation(params: {
  store: InMemoryFieldStore;
  fieldId: string;
  closingIssueNumbers: readonly number[];
  itemByIssue: ReadonlyMap<number, string>;
  mapping: readonly Readonly<{ specialistId: string; optionId: string }>[];
  scope: typeof reviewScope;
}) {
  const specialistByOption = new Map(
    params.mapping.map((entry) => [entry.optionId, entry.specialistId]),
  );
  const issues = params.closingIssueNumbers.map((issueNumber) => {
    const itemId = params.itemByIssue.get(issueNumber);
    if (!itemId) {
      throw new Error(`Missing Project item for closing issue #${issueNumber}`);
    }
    const optionIds = params.store.get(itemId)?.get(params.fieldId) ?? [];
    const specialistIds = optionIds.map((optionId) => {
      const specialistId = specialistByOption.get(optionId);
      if (!specialistId) {
        throw new Error(`Unknown Specialists option ID: ${optionId}`);
      }
      return specialistId;
    });
    return { issueNumber, specialistIds };
  });
  return { scope: params.scope, issues };
}

function baseFloorInput(): Omit<RoutingFloorInput, 'reviewScope' | 'linkedIssueObservation'> {
  return {
    classification: classifyChangedAreas(['docs/guide.md']),
    context: { labels: ['handbook'], risk: 'low' },
    conditions: { 'handbook-editor': { paths: ['docs/**'], labels: ['handbook'] } },
    policy: { mandatoryAgents: ['house-style'] },
  };
}

describe('closing-issue routing offline replay', () => {
  const itemByIssue = new Map<number, string>([
    [101, 'item-101'],
    [202, 'item-202'],
  ]);

  it('adds every specialist from the closing issue once and excludes unrelated items', () => {
    const proposals = proposeSpecialistsFieldValues(approvedInput, inventory);
    const store: InMemoryFieldStore = new Map();
    applyProposals(store, proposals);

    const linkedIssueObservation = readClosingIssueObservation({
      store,
      fieldId: FIELD_ID,
      closingIssueNumbers: [101],
      itemByIssue,
      mapping: trustedMapping,
      scope: reviewScope,
    });

    const result = evaluateRoutingFloor({
      ...baseFloorInput(),
      reviewScope,
      linkedIssueObservation,
    });

    expect(result.mandatoryAgents).toEqual([
      'api-shield',
      'doc-smith',
      'handbook-editor',
      'house-style',
      'threat-sentinel',
    ]);
    expect(result.mandatoryAgents.filter((agent) => agent === 'doc-smith')).toHaveLength(1);
    expect(result.mandatoryAgents).not.toContain('data-guard');
  });

  it('preserves all original mandatory agents when a Specialists selection is removed', () => {
    const proposals = proposeSpecialistsFieldValues(approvedInput, inventory);
    const store: InMemoryFieldStore = new Map();
    applyProposals(store, proposals);

    const baseline = evaluateRoutingFloor(baseFloorInput());
    expect(baseline.mandatoryAgents).toEqual(['doc-smith', 'handbook-editor', 'house-style']);

    // Simulate removing one selection from the closing issue field value.
    store.get('item-101')!.set(FIELD_ID, ['opt_api_shield']);
    const afterPartialRemoval = evaluateRoutingFloor({
      ...baseFloorInput(),
      reviewScope,
      linkedIssueObservation: readClosingIssueObservation({
        store,
        fieldId: FIELD_ID,
        closingIssueNumbers: [101],
        itemByIssue,
        mapping: trustedMapping,
        scope: reviewScope,
      }),
    });

    for (const agent of baseline.mandatoryAgents) {
      expect(afterPartialRemoval.mandatoryAgents).toContain(agent);
    }
    expect(afterPartialRemoval.mandatoryAgents).toContain('api-shield');
    expect(afterPartialRemoval.mandatoryAgents).not.toContain('threat-sentinel');

    // Simulate clearing the field completely.
    store.get('item-101')!.set(FIELD_ID, []);
    const afterFullRemoval = evaluateRoutingFloor({
      ...baseFloorInput(),
      reviewScope,
      linkedIssueObservation: readClosingIssueObservation({
        store,
        fieldId: FIELD_ID,
        closingIssueNumbers: [101],
        itemByIssue,
        mapping: trustedMapping,
        scope: reviewScope,
      }),
    });

    expect(afterFullRemoval.mandatoryAgents).toEqual(baseline.mandatoryAgents);
  });

  it('rejects a linked-issue observation whose head SHA does not match reviewScope', () => {
    const proposals = proposeSpecialistsFieldValues(approvedInput, inventory);
    const store: InMemoryFieldStore = new Map();
    applyProposals(store, proposals);

    const staleObservation = readClosingIssueObservation({
      store,
      fieldId: FIELD_ID,
      closingIssueNumbers: [101],
      itemByIssue,
      mapping: trustedMapping,
      scope: { ...reviewScope, headSha: STALE_HEAD_SHA },
    });

    expect(() =>
      evaluateRoutingFloor({
        ...baseFloorInput(),
        reviewScope,
        linkedIssueObservation: staleObservation,
      }),
    ).toThrow(/match the review scope/i);
  });

  it('rejects an unknown option ID during trusted mapping readback', () => {
    const store: InMemoryFieldStore = new Map([
      ['item-101', new Map([[FIELD_ID, ['opt_api_shield', 'opt_unknown']]])],
    ]);

    expect(() =>
      readClosingIssueObservation({
        store,
        fieldId: FIELD_ID,
        closingIssueNumbers: [101],
        itemByIssue,
        mapping: trustedMapping,
        scope: reviewScope,
      }),
    ).toThrow(/Unknown Specialists option ID: opt_unknown/);
  });
});
