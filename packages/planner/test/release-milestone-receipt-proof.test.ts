import { describe, expect, it } from 'vitest';
import {
  planProjectAdditions,
  VIEW_NAMES,
  type ExpectedField,
  type ProjectInventory,
} from '../src/project-additions.js';
import type { InventorySnapshot } from '../src/plan-object-diff.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';
import {
  renderProjectViewPreservedReceiptComment,
  type ProjectViewReceiptPreservationInput,
} from '../src/project-view-receipt-preservation.js';
import type {
  ReleaseFieldInput,
  ReleaseMilestoneObservation,
} from '../src/release-field-values.js';
import type { ReleaseFieldObservation } from '../src/planner-release-readback.js';
import {
  renderReleaseMilestoneReceiptComment,
  type ApprovedIssueMilestone,
  type IssueMilestoneObservation,
  type ReleaseMilestoneReceiptProofInput,
} from '../src/release-milestone-receipt-proof.js';

const projectId = 'project-id';
const releaseFieldId = 'field-release-id';
const optionM4Id = 'option-m4-id';
const optionM5Id = 'option-m5-id';
const milestoneM4Id = 'milestone-m4-id';
const milestoneM5Id = 'milestone-m5-id';

const binding = { repository: 'repo', session: 'session', version: 2, digest: 'draft-v2' };
const approvedObjects = [
  { key: 'issue:alpha', digest: 'alpha-v2' },
  { key: 'issue:beta', digest: 'beta-v1' },
] as const;
const objectInventory: InventorySnapshot = {
  repository: binding.repository,
  complete: true,
  objects: [{ key: 'issue:beta', digest: 'beta-v1', id: 'issue-beta-id' }],
};
const expectedFields: ExpectedField[] = [
  { name: 'Level', type: 'single_select', options: [] },
  { name: 'Component', type: 'single_select', options: [] },
  { name: 'Priority', type: 'single_select', options: [] },
  { name: 'Readiness', type: 'single_select', options: [] },
  { name: 'Readiness Note', type: 'text', options: [] },
  { name: 'Size', type: 'single_select', options: [] },
  { name: 'Release', type: 'single_select', options: ['M4', 'M5'] },
  { name: 'Specialists', type: 'multi_select', options: [] },
];

const view = (id: string, name: string, settings?: unknown) => ({ id, name, settings });

const preWriteInventory: ProjectInventory = {
  projectId,
  complete: true,
  fields: [],
  views: [
    view('custom-view-id', 'Customer Triage', {
      layout: 'table',
      filter: 'state:open label:customer',
      sort: { field: 'priority', direction: 'asc' },
    }),
  ],
};

const approvedViewProposals = planProjectAdditions(
  { projectId, fields: expectedFields, milestone: 'M4', release: 'M4', specialists: [] },
  preWriteInventory,
).operations.filter(({ kind }) => kind === 'create_view');

const defaultViews = VIEW_NAMES.map((name, index) =>
  view(`default-view-${index + 1}`, name, {
    layout: name === 'Status Board' ? 'board' : 'table',
    filter: `view:${index + 1}`,
  }),
);

const finalInventory: ProjectInventory = {
  projectId,
  complete: true,
  fields: [
    {
      id: releaseFieldId,
      name: 'Release',
      type: 'single_select',
      options: [
        { id: optionM4Id, name: 'M4' },
        { id: optionM5Id, name: 'M5' },
      ],
    },
  ],
  views: [
    ...defaultViews,
    view('custom-view-id', 'Customer Triage', {
      sort: { direction: 'asc', field: 'priority' },
      filter: 'state:open label:customer',
      layout: 'table',
    }),
  ],
};

const evidence: ReceiptEvidence[] = [
  { binding, key: 'issue:alpha', type: 'begin_write', atMs: 10 },
  {
    binding,
    key: 'issue:alpha',
    type: 'read_back',
    observation: { key: 'issue:alpha', digest: 'alpha-v2', id: 'issue-alpha-id' },
  },
  {
    binding,
    key: 'issue:beta',
    type: 'read_back',
    observation: { key: 'issue:beta', digest: 'beta-v1', id: 'issue-beta-id' },
  },
];

const projectReadbacks = [{ binding, projectId, url: 'https://example.com/project' }];
const firstViewReadbacks = [
  {
    binding,
    projectId,
    viewName: 'Hierarchy',
    viewId: 'default-view-1',
    url: 'https://example.com/project/views/hierarchy',
  },
];

const baseReceiptInput: ProjectViewReceiptPreservationInput = {
  binding,
  approvedBinding: binding,
  approvedObjects,
  objectInventory,
  evidence,
  triage: [
    {
      key: 'issue:alpha',
      priority: 'P1' as const,
      readiness: 'Ready' as const,
      size: 'S' as const,
      blockedBy: [],
    },
    {
      key: 'issue:beta',
      priority: 'P2' as const,
      readiness: 'Ready' as const,
      size: 'S' as const,
      blockedBy: [],
    },
  ],
  readiness: [
    { binding, key: 'issue:alpha', readbackId: 'issue-alpha-id', readiness: 'Ready' as const },
    { binding, key: 'issue:beta', readbackId: 'issue-beta-id', readiness: 'Ready' as const },
  ],
  issueNumberReadbacks: [
    { binding, key: 'issue:alpha', readbackId: 'issue-alpha-id', number: 12 },
    { binding, key: 'issue:beta', readbackId: 'issue-beta-id', number: 27 },
  ],
  expectedProjectId: projectId,
  approvedFirstViewName: 'Hierarchy',
  inventory: finalInventory,
  preWriteInventory,
  approvedViewProposals,
  projectReadbacks,
  firstViewReadbacks,
};

const releaseFieldInput: ReleaseFieldInput = {
  projectId,
  itemIds: ['item-alpha-id', 'item-beta-id'],
  assignments: [
    { itemId: 'item-alpha-id', milestoneId: milestoneM4Id },
    { itemId: 'item-beta-id', milestoneId: milestoneM5Id },
  ],
  field: {
    name: 'Release',
    type: 'single_select',
    options: ['M4', 'M5'],
  },
};

const releaseMilestones: ReleaseMilestoneObservation = {
  projectId,
  complete: true,
  milestones: [
    { id: milestoneM4Id, title: 'M4' },
    { id: milestoneM5Id, title: 'M5' },
  ],
};

const releaseFieldObservations: readonly ReleaseFieldObservation[] = [
  { projectId, itemId: 'item-alpha-id', fieldId: releaseFieldId, value: optionM4Id },
  { projectId, itemId: 'item-beta-id', fieldId: releaseFieldId, value: optionM5Id },
];

const approvedIssueMilestones: readonly ApprovedIssueMilestone[] = [
  { binding, issueKey: 'issue:alpha', milestoneId: milestoneM4Id },
  { binding, issueKey: 'issue:beta', milestoneId: milestoneM5Id },
];

const issueMilestoneReadbacks: readonly IssueMilestoneObservation[] = [
  {
    binding,
    projectId,
    issueKey: 'issue:alpha',
    issueReadbackId: 'issue-alpha-id',
    itemId: 'item-alpha-id',
    milestoneId: milestoneM4Id,
  },
  {
    binding,
    projectId,
    issueKey: 'issue:beta',
    issueReadbackId: 'issue-beta-id',
    itemId: 'item-beta-id',
    milestoneId: milestoneM5Id,
  },
];

const baseInput: ReleaseMilestoneReceiptProofInput = {
  ...baseReceiptInput,
  releaseFieldInput,
  releaseMilestones,
  releaseFieldObservations,
  approvedIssueMilestones,
  issueMilestoneReadbacks,
};

describe('release milestone receipt proof', () => {
  it('preserves the existing receipt comment byte for byte on a verified run', () => {
    const expected = renderProjectViewPreservedReceiptComment(baseReceiptInput);
    const actual = renderReleaseMilestoneReceiptComment(baseInput);

    expect(actual).toBe(expected);
  });

  it('rejects a matching Release field when the issue was moved to another milestone', () => {
    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        issueMilestoneReadbacks: [
          { ...issueMilestoneReadbacks[0]!, milestoneId: milestoneM5Id },
          issueMilestoneReadbacks[1]!,
        ],
      }),
    ).toThrow(/milestone mismatch/i);
  });

  it('rejects equal milestone titles backed by different milestone IDs', () => {
    const shadowMilestoneId = 'milestone-m4-shadow-id';
    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        issueMilestoneReadbacks: [
          { ...issueMilestoneReadbacks[0]!, milestoneId: shadowMilestoneId },
          issueMilestoneReadbacks[1]!,
        ],
      }),
    ).toThrow(/milestone mismatch/i);

    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        releaseMilestones: {
          projectId,
          complete: true,
          milestones: [
            { id: milestoneM4Id, title: 'M4' },
            { id: shadowMilestoneId, title: 'M4' },
            { id: milestoneM5Id, title: 'M5' },
          ],
        },
      }),
    ).toThrow(/duplicate observed milestone/i);
  });

  it('rejects missing issue milestone, approved milestone, and Release field observations', () => {
    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        issueMilestoneReadbacks: [issueMilestoneReadbacks[0]!],
      }),
    ).toThrow(/coverage mismatch/i);

    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        approvedIssueMilestones: [approvedIssueMilestones[0]!],
      }),
    ).toThrow(/coverage mismatch/i);

    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        releaseFieldObservations: [releaseFieldObservations[0]!],
      }),
    ).toThrow(/incomplete/i);
  });

  it('rejects swapped issue readback IDs, swapped item IDs, and swapped milestone assignments', () => {
    // Swapped issueReadbackId between approved issue keys.
    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        issueMilestoneReadbacks: [
          { ...issueMilestoneReadbacks[0]!, issueReadbackId: 'issue-beta-id' },
          { ...issueMilestoneReadbacks[1]!, issueReadbackId: 'issue-alpha-id' },
        ],
      }),
    ).toThrow(/readback identity mismatch/i);

    // Swapped itemId and milestoneId while keeping issueKey and issueReadbackId paired.
    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        issueMilestoneReadbacks: [
          {
            ...issueMilestoneReadbacks[0]!,
            itemId: 'item-beta-id',
            milestoneId: milestoneM5Id,
          },
          {
            ...issueMilestoneReadbacks[1]!,
            itemId: 'item-alpha-id',
            milestoneId: milestoneM4Id,
          },
        ],
      }),
    ).toThrow(/milestone mismatch/i);

    // Swapped itemId only when both issues share the same approved milestone.
    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        releaseFieldInput: {
          ...releaseFieldInput,
          assignments: [
            { itemId: 'item-alpha-id', milestoneId: milestoneM4Id },
            { itemId: 'item-beta-id', milestoneId: milestoneM4Id },
          ],
        },
        releaseFieldObservations: [
          { projectId, itemId: 'item-alpha-id', fieldId: releaseFieldId, value: optionM4Id },
          { projectId, itemId: 'item-beta-id', fieldId: releaseFieldId, value: optionM4Id },
        ],
        approvedIssueMilestones: [
          { binding, issueKey: 'issue:alpha', milestoneId: milestoneM4Id },
          { binding, issueKey: 'issue:beta', milestoneId: milestoneM4Id },
        ],
        issueMilestoneReadbacks: [
          { ...issueMilestoneReadbacks[0]!, itemId: 'item-beta-id', milestoneId: milestoneM4Id },
          { ...issueMilestoneReadbacks[1]!, itemId: 'item-beta-id', milestoneId: milestoneM4Id },
        ],
      }),
    ).toThrow(/duplicate/i);
  });

  it('rejects stale draft versions and mismatched receipt bindings', () => {
    const staleVersion = { ...binding, version: 1, digest: 'draft-v1' };
    const staleDigest = { ...binding, digest: 'draft-v2-stale' };

    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        issueMilestoneReadbacks: [
          { ...issueMilestoneReadbacks[0]!, binding: staleVersion },
          issueMilestoneReadbacks[1]!,
        ],
      }),
    ).toThrow(/binding mismatch/i);

    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        approvedIssueMilestones: [
          { ...approvedIssueMilestones[0]!, binding: staleDigest },
          approvedIssueMilestones[1]!,
        ],
      }),
    ).toThrow(/binding mismatch/i);

    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        binding: staleVersion,
      }),
    ).toThrow(/binding mismatch/i);
  });

  it('rejects Release field mismatches and foreign Project IDs', () => {
    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        releaseFieldObservations: [
          { projectId, itemId: 'item-alpha-id', fieldId: releaseFieldId, value: optionM5Id },
          releaseFieldObservations[1]!,
        ],
      }),
    ).toThrow(/mismatch/i);

    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        releaseFieldObservations: [
          { ...releaseFieldObservations[0]!, projectId: 'other-project' },
          releaseFieldObservations[1]!,
        ],
      }),
    ).toThrow(/Project/i);

    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        issueMilestoneReadbacks: [
          { ...issueMilestoneReadbacks[0]!, projectId: 'other-project' },
          issueMilestoneReadbacks[1]!,
        ],
      }),
    ).toThrow(/Project/i);
  });

  it('rejects incomplete readback evidence before delegating', () => {
    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        evidence: evidence.slice(0, 1),
      }),
    ).toThrow(/incomplete readback/i);
  });

  it('rejects duplicate approved issues and unknown release assignment items', () => {
    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        issueMilestoneReadbacks: [
          ...issueMilestoneReadbacks,
          {
            binding,
            projectId,
            issueKey: 'issue:alpha',
            issueReadbackId: 'issue-alpha-id',
            itemId: 'item-alpha-id',
            milestoneId: milestoneM4Id,
          },
        ],
      }),
    ).toThrow(/duplicate/i);

    expect(() =>
      renderReleaseMilestoneReceiptComment({
        ...baseInput,
        issueMilestoneReadbacks: [
          { ...issueMilestoneReadbacks[0]!, itemId: 'item-unknown-id' },
          issueMilestoneReadbacks[1]!,
        ],
      }),
    ).toThrow(/unknown.*item/i);
  });
});
