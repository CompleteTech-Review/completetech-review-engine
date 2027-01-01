import { describe, expect, it } from 'vitest';
import { classifyChangedAreas, evaluateRoutingFloor, type RoutingFloorInput } from '@ctr/core';
import {
  proposeSpecialistsFieldValues,
  type ProjectInventory,
  type SpecialistsFieldInput,
  type SpecialistsFieldProposal,
} from '@ctr/planner';
import {
  evaluateReferencedIssueSpecialistsPages,
  type SpecialistsFieldPage,
  type SpecialistsFieldPageReader,
} from '../src/specialist-field-pages.js';
import type { IssueAssociations, ReviewBinding } from '../src/referenced-issue-specialists.js';

const PROJECT_ID = 'PVT_turnover_project';
const FIELD_ID = 'PVTSSF_turnover_specialists';
const HEAD_SHA_1 = '1111111111111111111111111111111111111111';
const HEAD_SHA_2 = '2222222222222222222222222222222222222222';
const HEAD_1_OBSERVED_AT = new Date(1_000).toISOString();
const HEAD_2_OBSERVED_AT = new Date(1_020).toISOString();
const NOW = 1_050;
const MAX_READ_AGE_MS = 100;

const head1Binding: ReviewBinding = {
  repositoryId: '42',
  pullNumber: 19,
  headSha: HEAD_SHA_1,
};

const head2Binding: ReviewBinding = {
  repositoryId: '42',
  pullNumber: 19,
  headSha: HEAD_SHA_2,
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
        { name: 'House Style', id: 'opt_house_style' },
        { name: 'Threat Sentinel', id: 'opt_threat_sentinel' },
      ],
    },
  ],
};

const trustedMapping = [
  { specialistId: 'api-shield', optionId: 'opt_api_shield' },
  { specialistId: 'data-guard', optionId: 'opt_data_guard' },
  { specialistId: 'doc-smith', optionId: 'opt_doc_smith' },
  { specialistId: 'house-style', optionId: 'opt_house_style' },
  { specialistId: 'threat-sentinel', optionId: 'opt_threat_sentinel' },
] as const;

// 101: kept referenced issue across both heads (includes overlapping api-shield + policy-mandatory house-style)
// 202: closing issue on head 1 only (removed on head 2; overlaps api-shield, uniquely selects threat-sentinel)
// 303: closing issue added on head 2 (overlaps api-shield, uniquely selects data-guard)
// 404: unrelated Project item never linked to either head (uniquely selects doc-smith)
const approvedInput: SpecialistsFieldInput = {
  projectId: PROJECT_ID,
  itemIds: ['item-101', 'item-202', 'item-303', 'item-404'],
  assignments: [
    { itemId: 'item-101', specialistIds: ['api-shield', 'house-style'] },
    { itemId: 'item-202', specialistIds: ['api-shield', 'threat-sentinel'] },
    { itemId: 'item-303', specialistIds: ['api-shield', 'data-guard'] },
    { itemId: 'item-404', specialistIds: ['doc-smith'] },
  ],
  mapping: trustedMapping,
};

const itemByIssue = new Map<number, string>([
  [101, 'item-101'],
  [202, 'item-202'],
  [303, 'item-303'],
  [404, 'item-404'],
]);

const head1Associations: IssueAssociations = {
  binding: head1Binding,
  referencedIssueNumbers: [101],
  closingIssueNumbers: [202],
  itemByIssue,
};

const head2Associations: IssueAssociations = {
  binding: head2Binding,
  referencedIssueNumbers: [101],
  closingIssueNumbers: [303],
  itemByIssue,
};

const floor: Omit<RoutingFloorInput, 'reviewScope' | 'linkedIssueObservation'> = {
  classification: classifyChangedAreas(['src/api.ts']),
  context: { labels: [], risk: 'low' as const },
  conditions: {},
  policy: { mandatoryAgents: ['house-style'] },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function proposalsByItem(
  proposals: readonly SpecialistsFieldProposal[],
): Map<string, readonly string[]> {
  return new Map(proposals.map((proposal) => [proposal.itemId, [...proposal.optionIds]]));
}

function expectedUnion(
  baselineAgents: readonly string[],
  issueNumbers: readonly number[],
): string[] {
  const assignmentByItem = new Map(
    approvedInput.assignments.map((assignment) => [assignment.itemId, assignment.specialistIds]),
  );
  const union = new Set<string>(baselineAgents);
  for (const issueNumber of issueNumbers) {
    const itemId = itemByIssue.get(issueNumber);
    if (!itemId) throw new Error(`Missing item for issue #${issueNumber}`);
    for (const specialistId of assignmentByItem.get(itemId) ?? []) {
      union.add(specialistId);
    }
  }
  return [...union].sort();
}

function createPaginatedReader(params: {
  values: ReadonlyMap<string, readonly string[]>;
  observedAt: string;
  cursorPrefix: string;
  itemIdsOrder: readonly string[];
  requests: Array<{ cursor: string | null; itemIds: readonly string[] }>;
  finalPageGate?: Promise<SpecialistsFieldPage>;
}): SpecialistsFieldPageReader {
  return async (request) => {
    params.requests.push({ cursor: request.cursor, itemIds: [...request.itemIds] });
    const [firstItem, secondItem] = params.itemIdsOrder;
    if (request.cursor === null) {
      return {
        projectId: PROJECT_ID,
        fieldId: FIELD_ID,
        observedAt: params.observedAt,
        items: [{ itemId: firstItem!, optionIds: [...(params.values.get(firstItem!) ?? [])] }],
        hasNextPage: true,
        endCursor: `${params.cursorPrefix}-page-2`,
      };
    }
    if (params.finalPageGate) {
      return params.finalPageGate;
    }
    return {
      projectId: PROJECT_ID,
      fieldId: FIELD_ID,
      observedAt: params.observedAt,
      items: [{ itemId: secondItem!, optionIds: [...(params.values.get(secondItem!) ?? [])] }],
      hasNextPage: false,
      endCursor: null,
    };
  };
}

describe('specialist routing across PR head turnover', () => {
  it('requests fresh pages per head, matches baseline plus exact union, and preserves each scope when the older read finishes last', async () => {
    const proposals = proposeSpecialistsFieldValues(approvedInput, inventory);
    expect(proposals).toHaveLength(4);
    const values = proposalsByItem(proposals);
    const baseline = evaluateRoutingFloor(floor);

    const head1Requests: Array<{ cursor: string | null; itemIds: readonly string[] }> = [];
    const head2Requests: Array<{ cursor: string | null; itemIds: readonly string[] }> = [];
    const head1FinalPage = deferred<SpecialistsFieldPage>();
    const completionOrder: string[] = [];

    const head1Promise = evaluateReferencedIssueSpecialistsPages({
      projectId: PROJECT_ID,
      fieldId: FIELD_ID,
      binding: head1Binding,
      associations: head1Associations,
      mapping: trustedMapping,
      readPage: createPaginatedReader({
        values,
        observedAt: HEAD_1_OBSERVED_AT,
        cursorPrefix: 'h1',
        itemIdsOrder: ['item-101', 'item-202'],
        requests: head1Requests,
        finalPageGate: head1FinalPage.promise,
      }),
      maxReadAgeMs: MAX_READ_AGE_MS,
      maxPages: 4,
      now: NOW,
      floor,
    }).then((result) => {
      completionOrder.push('head-1');
      return result;
    });

    const head2Promise = evaluateReferencedIssueSpecialistsPages({
      projectId: PROJECT_ID,
      fieldId: FIELD_ID,
      binding: head2Binding,
      associations: head2Associations,
      mapping: trustedMapping,
      readPage: createPaginatedReader({
        values,
        observedAt: HEAD_2_OBSERVED_AT,
        cursorPrefix: 'h2',
        itemIdsOrder: ['item-101', 'item-303'],
        requests: head2Requests,
      }),
      maxReadAgeMs: MAX_READ_AGE_MS,
      maxPages: 4,
      now: NOW,
      floor,
    }).then((result) => {
      completionOrder.push('head-2');
      return result;
    });

    // Head 2 completes while Head 1's final page read is still pending.
    const head2Result = await head2Promise;
    expect(completionOrder).toEqual(['head-2']);

    head1FinalPage.resolve({
      projectId: PROJECT_ID,
      fieldId: FIELD_ID,
      observedAt: HEAD_1_OBSERVED_AT,
      items: [{ itemId: 'item-202', optionIds: [...(values.get('item-202') ?? [])] }],
      hasNextPage: false,
      endCursor: null,
    });
    const head1Result = await head1Promise;
    expect(completionOrder).toEqual(['head-2', 'head-1']);

    // Each head issues fresh paginated requests scoped only to its own linked issues.
    expect(head1Requests).toEqual([
      { cursor: null, itemIds: ['item-101', 'item-202'] },
      { cursor: 'h1-page-2', itemIds: ['item-101', 'item-202'] },
    ]);
    expect(head2Requests).toEqual([
      { cursor: null, itemIds: ['item-101', 'item-303'] },
      { cursor: 'h2-page-2', itemIds: ['item-101', 'item-303'] },
    ]);

    // Each routing result equals the baseline plus the exact current union of its linked issues.
    expect(head1Result.mandatoryAgents).toEqual(
      expectedUnion(baseline.mandatoryAgents, [101, 202]),
    );
    expect(head2Result.mandatoryAgents).toEqual(
      expectedUnion(baseline.mandatoryAgents, [101, 303]),
    );

    // Selection unique to removed closing issue #202 stays in head 1 only.
    expect(head1Result.mandatoryAgents).toContain('threat-sentinel');
    expect(head2Result.mandatoryAgents).not.toContain('threat-sentinel');

    // Selection unique to added closing issue #303 appears in head 2 only.
    expect(head1Result.mandatoryAgents).not.toContain('data-guard');
    expect(head2Result.mandatoryAgents).toContain('data-guard');

    // Overlapping and policy-mandatory agents remain deduplicated in both results.
    for (const result of [head1Result, head2Result]) {
      expect(result.mandatoryAgents.filter((agent) => agent === 'api-shield')).toHaveLength(1);
      expect(result.mandatoryAgents.filter((agent) => agent === 'house-style')).toHaveLength(1);
      expect(result.mandatoryAgents).not.toContain('doc-smith');
    }
  });

  it('rejects a stale issue association when evaluating a newer head binding', async () => {
    const proposals = proposeSpecialistsFieldValues(approvedInput, inventory);
    const values = proposalsByItem(proposals);
    const requests: Array<{ cursor: string | null; itemIds: readonly string[] }> = [];

    await expect(
      evaluateReferencedIssueSpecialistsPages({
        projectId: PROJECT_ID,
        fieldId: FIELD_ID,
        binding: head2Binding,
        associations: head1Associations,
        mapping: trustedMapping,
        readPage: createPaginatedReader({
          values,
          observedAt: HEAD_2_OBSERVED_AT,
          cursorPrefix: 'stale',
          itemIdsOrder: ['item-101', 'item-202'],
          requests,
        }),
        maxReadAgeMs: MAX_READ_AGE_MS,
        maxPages: 4,
        now: NOW,
        floor,
      }),
    ).rejects.toThrow(/issue associations do not match the trusted review binding/);
    expect(requests).toEqual([
      { cursor: null, itemIds: ['item-101', 'item-202'] },
      { cursor: 'stale-page-2', itemIds: ['item-101', 'item-202'] },
    ]);
  });

  it('rejects a partial inventory for the new head without returning a partial routing result', async () => {
    const proposals = proposeSpecialistsFieldValues(approvedInput, inventory);
    const values = proposalsByItem(proposals);
    const requests: Array<{ cursor: string | null; itemIds: readonly string[] }> = [];

    await expect(
      evaluateReferencedIssueSpecialistsPages({
        projectId: PROJECT_ID,
        fieldId: FIELD_ID,
        binding: head2Binding,
        associations: head2Associations,
        mapping: trustedMapping,
        readPage: async (request) => {
          requests.push({ cursor: request.cursor, itemIds: [...request.itemIds] });
          return {
            projectId: PROJECT_ID,
            fieldId: FIELD_ID,
            observedAt: HEAD_2_OBSERVED_AT,
            items: [{ itemId: 'item-101', optionIds: [...(values.get('item-101') ?? [])] }],
            hasNextPage: false,
            endCursor: null,
          };
        },
        maxReadAgeMs: MAX_READ_AGE_MS,
        maxPages: 4,
        now: NOW,
        floor,
      }),
    ).rejects.toThrow(/incomplete Specialists item inventory/);
    expect(requests).toEqual([{ cursor: null, itemIds: ['item-101', 'item-303'] }]);
  });
});
