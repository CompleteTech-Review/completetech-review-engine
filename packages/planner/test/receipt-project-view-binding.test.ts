import { describe, expect, it } from 'vitest';
import { renderReceiptProjectViewBindingComment } from '../src/receipt-project-view-binding.js';
import type { ReceiptNumberReadbackInput } from '../src/receipt-number-readback.js';
import type { ProjectInventory } from '../src/project-additions.js';

const binding = { repository: 'repo', session: 'session', version: 2, digest: 'draft-v2' };
const base: Omit<ReceiptNumberReadbackInput, 'projectUrl' | 'firstViewUrl'> = {
  binding,
  approvedBinding: binding,
  plan: [{ key: 'issue:alpha', digest: 'alpha', action: 'no_op', id: 'issue-id' }],
  evidence: [
    {
      binding,
      key: 'issue:alpha',
      type: 'read_back',
      observation: { key: 'issue:alpha', digest: 'alpha', id: 'issue-id' },
    },
  ],
  approvedCounts: { issue: 1, label: 0, milestone: 0, sub_issue: 0, blocked_by: 0 },
  triage: [{ key: 'issue:alpha', priority: 'P1', readiness: 'Ready', size: 'S', blockedBy: [] }],
  readiness: [{ binding, key: 'issue:alpha', readbackId: 'issue-id', readiness: 'Ready' }],
  issueNumberReadbacks: [{ binding, key: 'issue:alpha', readbackId: 'issue-id', number: 12 }],
};
const inventory: ProjectInventory = {
  projectId: 'project-id',
  complete: true,
  fields: [],
  views: [
    { name: 'Customer view', id: 'customer-view-id' },
    { name: 'First view', id: 'first-view-id' },
    { name: 'Other view', id: 'other-view-id' },
  ],
};
const projectReadbacks = [{ binding, projectId: 'project-id', url: 'https://example.com/project' }];
const firstViewReadbacks = [
  {
    binding,
    projectId: 'project-id',
    viewName: 'First view',
    viewId: 'first-view-id',
    url: 'https://example.com/project/views/first',
  },
];
const input = {
  ...base,
  expectedProjectId: 'project-id',
  approvedFirstViewName: 'First view',
  inventory,
  projectReadbacks,
  firstViewReadbacks,
};

describe('receipt Project and first-view binding', () => {
  it('resolves exact stable view identity from reordered inventory with extra customer views', () => {
    const text = renderReceiptProjectViewBindingComment(input);
    expect(text).toContain('[Project](https://example.com/project)');
    expect(text).toContain('[First view](https://example.com/project/views/first)');
  });

  it('rejects an incorrect view ID even when the approved name is present', () => {
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...input,
        firstViewReadbacks: [{ ...firstViewReadbacks[0]!, viewId: 'customer-view-id' }],
      }),
    ).toThrow(/view/i);
  });

  it('rejects unsafe URL observations through the renderer safety check', () => {
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...input,
        firstViewReadbacks: [{ ...firstViewReadbacks[0]!, url: 'https://example.com/)<unsafe' }],
      }),
    ).toThrow(/unsafe link/i);
  });

  it('rejects stale, mismatched, absent, ambiguous, incomplete, and conflicting observations', () => {
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...input,
        approvedBinding: { ...binding, version: 1 },
      }),
    ).toThrow(/binding/i);
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...input,
        projectReadbacks: [{ ...projectReadbacks[0]!, projectId: 'other' }],
      }),
    ).toThrow(/Project/i);
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...input,
        inventory: { ...inventory, projectId: 'other' },
      }),
    ).toThrow(/Project/i);
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...input,
        inventory: { ...inventory, complete: false } as unknown as ProjectInventory,
      }),
    ).toThrow(/complete/i);
    expect(() =>
      renderReceiptProjectViewBindingComment({ ...input, approvedFirstViewName: 'Absent' }),
    ).toThrow(/view/i);
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...input,
        inventory: {
          ...inventory,
          views: [...inventory.views, { name: 'First view', id: 'second-id' }],
        },
      }),
    ).toThrow(/view/i);
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...input,
        projectReadbacks: [
          ...projectReadbacks,
          { ...projectReadbacks[0]!, url: 'https://example.com/other' },
        ],
      }),
    ).toThrow(/conflict/i);
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...input,
        firstViewReadbacks: [
          { ...firstViewReadbacks[0]!, binding: { ...binding, digest: 'stale' } },
        ],
      }),
    ).toThrow(/binding/i);
  });
});
