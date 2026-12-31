import { describe, expect, it } from 'vitest';
import { renderReceiptApprovedRosterBindingComment } from '../src/receipt-approved-roster-binding.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { InventorySnapshot } from '../src/plan-object-diff.js';
import type { ProjectInventory } from '../src/project-additions.js';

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
const projectInventory: ProjectInventory = {
  projectId: 'project-id',
  complete: true,
  fields: [],
  views: [{ name: 'First view', id: 'first-view-id' }],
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
const input: Parameters<typeof renderReceiptApprovedRosterBindingComment>[0] = {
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
  expectedProjectId: 'project-id',
  approvedFirstViewName: 'First view',
  inventory: projectInventory,
  projectReadbacks,
  firstViewReadbacks,
};

describe('receipt approved roster binding', () => {
  it('derives counts, plan actions, and noncontiguous issue numbers from the exact roster', () => {
    const text = renderReceiptApprovedRosterBindingComment(input);
    expect(text).toContain('Created: 1; Updated: 0; Reused unchanged: 1');
    expect(text).toContain('Issues: 2; Labels: 0; Milestones: 0');
    expect(text).toContain('Issue numbers: #12, #27');
    expect(text).toContain('Ready issues: 2 of 2');
  });

  it('rejects a roster substitution even when its counts are unchanged', () => {
    expect(() =>
      renderReceiptApprovedRosterBindingComment({
        ...input,
        approvedObjects: [
          { key: 'issue:alpha', digest: 'alpha-v2' },
          { key: 'issue:gamma', digest: 'gamma-v1' },
        ],
      }),
    ).toThrow(/evidence|readback|triage|coverage/i);
  });

  it('rejects a changed draft digest and every stale binding observation', () => {
    expect(() =>
      renderReceiptApprovedRosterBindingComment({
        ...input,
        approvedBinding: { ...binding, digest: 'new-draft' },
      }),
    ).toThrow(/binding/i);
    expect(() =>
      renderReceiptApprovedRosterBindingComment({
        ...input,
        evidence: evidence.map((event) => ({
          ...event,
          binding: { ...binding, digest: 'old-draft' },
        })),
      }),
    ).toThrow(/binding/i);
    expect(() =>
      renderReceiptApprovedRosterBindingComment({
        ...input,
        approvedObjects: [{ key: 'issue:alpha', digest: 'changed-content' }, approvedObjects[1]],
      }),
    ).toThrow(/readback|evidence/i);
  });

  it('rejects stale view evidence and an outstanding readback', () => {
    expect(() =>
      renderReceiptApprovedRosterBindingComment({
        ...input,
        firstViewReadbacks: [{ ...firstViewReadbacks[0]!, viewId: 'stale-view-id' }],
      }),
    ).toThrow(/view/i);
    expect(() =>
      renderReceiptApprovedRosterBindingComment({ ...input, evidence: evidence.slice(0, 2) }),
    ).toThrow(/incomplete readback/i);
  });
});
