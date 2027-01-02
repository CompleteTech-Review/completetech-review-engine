import { describe, expect, it, vi } from 'vitest';
import { renderReceiptApprovedRosterBindingComment } from '../src/receipt-approved-roster-binding.js';
import type { ReceiptEvidence } from '../src/partial-write-receipt.js';
import type { InventorySnapshot } from '../src/plan-object-diff.js';
import type { ProjectInventory } from '../src/project-additions.js';

const binding = { repository: 'repo', session: 'session', version: 2, digest: 'draft-v2' };
const approvedObjects = [
  { key: 'issue:alpha', digest: 'alpha-v2' },
  { key: 'issue:beta', digest: 'beta-v1' },
  { key: 'issue:gamma', digest: 'gamma-v1' },
] as const;
const objectInventory: InventorySnapshot = {
  repository: binding.repository,
  complete: true,
  objects: [{ key: 'issue:beta', digest: 'beta-v1', id: 'issue-beta-id' }],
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
  { binding, key: 'issue:gamma', type: 'begin_write', atMs: 20 },
  {
    binding,
    key: 'issue:gamma',
    type: 'read_back',
    observation: { key: 'issue:gamma', digest: 'gamma-v1', id: 'issue-gamma-id' },
  },
];
const projectReadbacks = [{ binding, projectId: 'project-id', url: 'https://example.com/project' }];
const firstViewReadbacks = [
  {
    binding,
    projectId: 'project-id',
    viewName: 'Hierarchy',
    viewId: 'view-hierarchy-id',
    url: 'https://example.com/project/views/hierarchy',
  },
];

function makeSettings(tag: string) {
  return {
    layout: 'table',
    opaque: { tag, filters: ['status:open'], nested: { rank: 3 } },
  };
}

function makeInventory(overrides: Partial<ProjectInventory> = {}): ProjectInventory {
  return {
    projectId: 'project-id',
    complete: true,
    fields: [
      {
        name: 'Readiness',
        type: 'single_select',
        id: 'field-readiness-id',
        options: [
          { name: 'Ready', id: 'option-ready-id' },
          { name: 'Blocked', id: 'option-blocked-id' },
        ],
      },
    ],
    views: [
      { name: 'Customer view', id: 'view-customer-id', settings: makeSettings('customer') },
      { name: 'Hierarchy', id: 'view-hierarchy-id', settings: makeSettings('hierarchy') },
      { name: 'Ready Queue', id: 'view-ready-id', settings: makeSettings('ready') },
    ],
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<Parameters<typeof renderReceiptApprovedRosterBindingComment>[0]> = {},
): Parameters<typeof renderReceiptApprovedRosterBindingComment>[0] {
  return {
    binding,
    approvedBinding: binding,
    approvedObjects,
    objectInventory,
    evidence,
    triage: [
      { key: 'issue:alpha', priority: 'P1', readiness: 'Ready', size: 'S', blockedBy: [] },
      { key: 'issue:beta', priority: 'P2', readiness: 'Ready', size: 'S', blockedBy: [] },
      {
        key: 'issue:gamma',
        priority: 'P2',
        readiness: 'Blocked',
        readinessNote: 'Waiting on alpha',
        size: 'M',
        blockedBy: ['issue:alpha'],
      },
    ],
    readiness: [
      { binding, key: 'issue:alpha', readbackId: 'issue-alpha-id', readiness: 'Ready' },
      { binding, key: 'issue:beta', readbackId: 'issue-beta-id', readiness: 'Ready' },
      { binding, key: 'issue:gamma', readbackId: 'issue-gamma-id', readiness: 'Blocked' },
    ],
    issueNumberReadbacks: [
      { binding, key: 'issue:alpha', readbackId: 'issue-alpha-id', number: 10 },
      { binding, key: 'issue:beta', readbackId: 'issue-beta-id', number: 11 },
      { binding, key: 'issue:gamma', readbackId: 'issue-gamma-id', number: 25 },
    ],
    expectedProjectId: 'project-id',
    approvedFirstViewName: 'Hierarchy',
    inventory: makeInventory(),
    projectReadbacks,
    firstViewReadbacks,
    ...overrides,
  };
}

describe('receipt view identity uniqueness', () => {
  it('renders identical ranges and counts for reordered unique views and repeated URL confirmations', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('network access is not allowed');
    });
    try {
      const base = makeInput();
      const baseText = renderReceiptApprovedRosterBindingComment(base);
      const reordered = makeInput({
        inventory: makeInventory({
          views: [
            { name: 'Ready Queue', id: 'view-ready-id', settings: makeSettings('ready') },
            { name: 'Hierarchy', id: 'view-hierarchy-id', settings: makeSettings('hierarchy') },
            { name: 'Customer view', id: 'view-customer-id', settings: makeSettings('customer') },
          ],
        }),
        projectReadbacks: [...projectReadbacks, { ...projectReadbacks[0]! }],
        firstViewReadbacks: [...firstViewReadbacks, { ...firstViewReadbacks[0]! }],
      });
      const reorderedText = renderReceiptApprovedRosterBindingComment(reordered);

      expect(reorderedText).toBe(baseText);
      expect(baseText).toContain('Created: 2; Updated: 0; Reused unchanged: 1');
      expect(baseText).toContain('Issues: 3; Labels: 0; Milestones: 0');
      expect(baseText).toContain('Issue numbers: #10–#11, #25');
      expect(baseText).toContain('Ready issues: 2 of 3');
      expect(baseText).toContain('[Project](https://example.com/project)');
      expect(baseText).toContain('[First view](https://example.com/project/views/hierarchy)');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('preserves opaque view settings untouched', () => {
    const settings = {
      layout: 'board',
      opaque: { owner: 'customer', nested: { flags: [1, 2, 3] } },
    };
    const snapshot = structuredClone(settings);
    const inventory = makeInventory({
      views: [
        { name: 'Customer view', id: 'view-customer-id', settings },
        { name: 'Hierarchy', id: 'view-hierarchy-id', settings: { custom: true } },
      ],
    });

    const text = renderReceiptApprovedRosterBindingComment(makeInput({ inventory }));

    expect(text).toContain('[First view](https://example.com/project/views/hierarchy)');
    expect(settings).toEqual(snapshot);
  });

  it('rejects duplicate view IDs under a second name even when URL observations agree', () => {
    expect(() =>
      renderReceiptApprovedRosterBindingComment(
        makeInput({
          inventory: makeInventory({
            views: [
              { name: 'Hierarchy', id: 'view-hierarchy-id' },
              { name: 'Shadow view', id: 'view-hierarchy-id' },
            ],
          }),
        }),
      ),
    ).toThrow(/inventory ID/i);
  });

  it('rejects collisions between the selected view ID and Project, field, or option IDs', () => {
    expect(() =>
      renderReceiptApprovedRosterBindingComment(
        makeInput({
          inventory: makeInventory({
            projectId: 'project-id',
            views: [{ name: 'Hierarchy', id: 'project-id' }],
          }),
          firstViewReadbacks: [{ ...firstViewReadbacks[0]!, viewId: 'project-id' }],
        }),
      ),
    ).toThrow(/inventory ID/i);

    expect(() =>
      renderReceiptApprovedRosterBindingComment(
        makeInput({
          inventory: makeInventory({
            fields: [
              {
                name: 'Readiness',
                type: 'single_select',
                id: 'view-hierarchy-id',
                options: [{ name: 'Ready', id: 'option-ready-id' }],
              },
            ],
          }),
        }),
      ),
    ).toThrow(/inventory ID/i);

    expect(() =>
      renderReceiptApprovedRosterBindingComment(
        makeInput({
          inventory: makeInventory({
            fields: [
              {
                name: 'Readiness',
                type: 'single_select',
                id: 'field-readiness-id',
                options: [{ name: 'Ready', id: 'view-hierarchy-id' }],
              },
            ],
          }),
        }),
      ),
    ).toThrow(/inventory ID/i);
  });

  it('rejects invalid or colliding non-selected inventory entries', () => {
    expect(() =>
      renderReceiptApprovedRosterBindingComment(
        makeInput({
          inventory: makeInventory({
            views: [
              { name: 'Hierarchy', id: 'view-hierarchy-id' },
              { name: 'Other A', id: 'field-readiness-id' },
            ],
          }),
        }),
      ),
    ).toThrow(/inventory ID/i);

    expect(() =>
      renderReceiptApprovedRosterBindingComment(
        makeInput({
          inventory: makeInventory({
            fields: [
              {
                name: 'Readiness',
                type: 'single_select',
                id: 'field-readiness-id',
                options: [
                  { name: 'Ready', id: 'option-ready-id' },
                  { name: 'Blocked', id: 'option-ready-id' },
                ],
              },
            ],
          }),
        }),
      ),
    ).toThrow(/inventory ID/i);

    expect(() =>
      renderReceiptApprovedRosterBindingComment(
        makeInput({
          inventory: makeInventory({
            fields: [
              {
                name: 'Readiness',
                type: 'single_select',
                id: 'field-readiness-id',
                options: [
                  { name: 'Ready', id: 'option-1' },
                  { name: 'Ready', id: 'option-2' },
                ],
              },
            ],
          }),
        }),
      ),
    ).toThrow(/option/i);
  });

  it('rejects oversized or sparse inventory lists and oversized IDs', () => {
    expect(() =>
      renderReceiptApprovedRosterBindingComment(
        makeInput({
          inventory: makeInventory({
            fields: [
              {
                name: 'Readiness',
                type: 'single_select',
                id: 'f'.repeat(257),
                options: [],
              },
            ],
          }),
        }),
      ),
    ).toThrow(/inventory ID/i);

    expect(() =>
      renderReceiptApprovedRosterBindingComment(
        makeInput({
          inventory: makeInventory({
            views: Array.from({ length: 501 }, (_, index) => ({
              name: `View ${index}`,
              id: `view-${index}`,
            })),
          }),
        }),
      ),
    ).toThrow(/oversized/i);
  });
});
