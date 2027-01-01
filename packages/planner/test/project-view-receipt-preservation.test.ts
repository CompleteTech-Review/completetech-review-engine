import { describe, expect, it } from 'vitest';
import {
  planProjectAdditions,
  VIEW_NAMES,
  type ExpectedField,
  type ProjectInventory,
} from '../src/project-additions.js';
import type { InventorySnapshot } from '../src/plan-object-diff.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';
import { renderReceiptApprovedRosterBindingComment } from '../src/receipt-approved-roster-binding.js';
import {
  renderProjectViewPreservedReceiptComment,
  type ProjectViewReceiptPreservationInput,
} from '../src/project-view-receipt-preservation.js';

const projectId = 'project-id';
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
  { name: 'Release', type: 'single_select', options: ['M4'] },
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
  fields: [],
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

const baseReceiptInput: Parameters<typeof renderReceiptApprovedRosterBindingComment>[0] = {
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
  projectReadbacks,
  firstViewReadbacks,
};

const baseInput: ProjectViewReceiptPreservationInput = {
  ...baseReceiptInput,
  preWriteInventory,
  approvedViewProposals,
};

describe('project view preservation receipt composition', () => {
  it('renders byte-for-byte identical output when all six default views and unrelated custom view are preserved', () => {
    const expected = renderReceiptApprovedRosterBindingComment(baseReceiptInput);
    const actual = renderProjectViewPreservedReceiptComment(baseInput);

    expect(actual).toBe(expected);
  });

  it('accepts an already-complete pre-write inventory when no new views are proposed', () => {
    const allPresentPreWrite: ProjectInventory = {
      ...finalInventory,
      views: [...finalInventory.views],
    };
    const expected = renderReceiptApprovedRosterBindingComment(baseReceiptInput);
    const actual = renderProjectViewPreservedReceiptComment({
      ...baseInput,
      preWriteInventory: allPresentPreWrite,
      approvedViewProposals: [],
    });

    expect(actual).toBe(expected);
  });

  it('withholds the receipt when an unrelated custom view filter changes without leaking settings values', () => {
    const changedFilterInventory: ProjectInventory = {
      ...finalInventory,
      views: finalInventory.views.map((entry) =>
        entry.id === 'custom-view-id'
          ? view(entry.id, entry.name, {
              layout: 'table',
              filter: 'state:closed label:secret-filter',
              sort: { field: 'priority', direction: 'asc' },
            })
          : entry,
      ),
    };

    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        inventory: changedFilterInventory,
      }),
    ).toThrow(/settings_changed/);
    try {
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        inventory: changedFilterInventory,
      });
    } catch (error) {
      expect(String(error)).not.toContain('secret-filter');
      expect(String(error)).not.toContain('label:customer');
    }
  });

  it('withholds the receipt when an unrelated custom view is replaced under the same name', () => {
    const replacedCustomInventory: ProjectInventory = {
      ...finalInventory,
      views: finalInventory.views.map((entry) =>
        entry.id === 'custom-view-id'
          ? view('replacement-custom-id', entry.name, entry.settings)
          : entry,
      ),
    };

    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        inventory: replacedCustomInventory,
      }),
    ).toThrow(/replaced/);
  });

  it('withholds the receipt when a proposed default view is missing', () => {
    const missingProposedInventory: ProjectInventory = {
      ...finalInventory,
      views: finalInventory.views.filter((entry) => entry.name !== 'Ready Queue'),
    };

    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        inventory: missingProposedInventory,
      }),
    ).toThrow(/proposed_view_missing/);
  });

  it('withholds the receipt when existing view settings are unreadable or missing', () => {
    const unreadableSettingsInventory: ProjectInventory = {
      ...finalInventory,
      views: finalInventory.views.map((entry) =>
        entry.id === 'custom-view-id' ? view(entry.id, entry.name, undefined) : entry,
      ),
    };

    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        inventory: unreadableSettingsInventory,
      }),
    ).toThrow(/settings_unverified/);
  });

  it('withholds the receipt when either inventory targets the wrong Project', () => {
    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        preWriteInventory: { ...preWriteInventory, projectId: 'other-project' },
      }),
    ).toThrow(/Project inventory binding mismatch/);

    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        inventory: { ...finalInventory, projectId: 'other-project' },
      }),
    ).toThrow(/Project inventory binding mismatch/);

    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        preWriteInventory: { ...preWriteInventory, projectId: 'other-project' },
        inventory: { ...finalInventory, projectId: 'other-project' },
      }),
    ).toThrow(/Project inventory binding mismatch/);
  });

  it('withholds the receipt when the first-view URL observation is stale even though all views are preserved', () => {
    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        firstViewReadbacks: [{ ...firstViewReadbacks[0]!, viewId: 'stale-view-id' }],
      }),
    ).toThrow(/view/i);

    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        projectReadbacks: [
          { ...projectReadbacks[0]!, binding: { ...binding, digest: 'stale-draft' } },
        ],
      }),
    ).toThrow(/binding/i);
  });

  it('withholds the receipt when an inventory snapshot is incomplete', () => {
    expect(() =>
      renderProjectViewPreservedReceiptComment({
        ...baseInput,
        inventory: { ...finalInventory, complete: false } as unknown as ProjectInventory,
      }),
    ).toThrow(/observation_incomplete/);
  });
});
