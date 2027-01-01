import { describe, expect, it } from 'vitest';
import { comparePlannerReleaseReadback } from '../src/planner-release-readback.js';
import {
  planProjectAdditions,
  type ExpectedField,
  type ProjectInventory,
} from '../src/project-additions.js';
import {
  readProjectInventory,
  type ProjectInventoryPage,
  type ProjectInventorySource,
} from '../src/project-inventory-reader.js';

const projectId = 'synthetic-project';
const fields: ExpectedField[] = [
  { name: 'Level', type: 'single_select', options: ['Initiative', 'Epic', 'Task'] },
  { name: 'Component', type: 'single_select', options: ['API', 'Web'] },
  { name: 'Priority', type: 'single_select', options: ['P0', 'P1', 'P2'] },
  { name: 'Readiness', type: 'single_select', options: ['Ready', 'Blocked'] },
  { name: 'Readiness Note', type: 'text', options: [] },
  { name: 'Size', type: 'single_select', options: ['S', 'M', 'L'] },
  { name: 'Release', type: 'single_select', options: ['M4'] },
  { name: 'Specialists', type: 'multi_select', options: ['Security', 'QA'] },
];
const viewNames = [
  'Hierarchy',
  'Release Plan',
  'Status Board',
  'Ready Queue',
  'Blocked and Needs Input',
  'By Component',
] as const;
const proposalInput = {
  projectId,
  fields,
  milestone: 'M4',
  release: 'M4',
  specialists: ['Security', 'QA'],
};

type StoredField = {
  id: string;
  name: string;
  type: string;
  options: { id: string; name: string }[];
  settings?: unknown;
};
type StoredView = { id: string; name: string; settings?: unknown };
type Store = { fields: StoredField[]; views: StoredView[] };

function page<T>(nodes: readonly T[], hasNextPage: boolean, endCursor: string | null) {
  return { projectId, nodes, hasNextPage, endCursor } satisfies ProjectInventoryPage<T>;
}

function paginatedSource(store: Store, pageSize: number): ProjectInventorySource {
  const slice = <T>(values: readonly T[], after: string | null) => {
    const start = after === null ? 0 : Number(after);
    const nodes = values.slice(start, start + pageSize);
    const next = start + nodes.length;
    const hasNextPage = next < values.length;
    return page(nodes, hasNextPage, hasNextPage ? String(next) : null);
  };
  return {
    async readProject(id) {
      return { id };
    },
    async readFields(_id, after) {
      return slice(store.fields, after);
    },
    async readOptions(_id, fieldId, after) {
      const field = store.fields.find(({ id }) => id === fieldId);
      if (!field) throw new Error(`unknown field ${fieldId}`);
      return { ...slice(field.options, after), fieldId };
    },
    async readViews(_id, after) {
      return slice(store.views, after);
    },
  };
}

function applyProposedAdditions(store: Store, inventory: ProjectInventory): void {
  let sequence = 0;
  const nextId = () => `synthetic-added-${++sequence}`;
  const plan = planProjectAdditions(proposalInput, inventory);
  for (const operation of plan.operations) {
    if (operation.kind === 'create_field') {
      store.fields.push({
        id: nextId(),
        name: operation.field.name,
        type: operation.field.type,
        options: operation.field.options.map((name) => ({ id: nextId(), name })),
      });
    } else if (operation.kind === 'create_option') {
      const field = store.fields.find(({ id }) => id === operation.fieldId);
      if (!field) throw new Error(`unknown field ${operation.fieldId}`);
      field.options.push({ id: nextId(), name: operation.name });
    } else {
      store.views.push({ id: nextId(), name: operation.name, settings: { layout: 'table' } });
    }
  }
}

describe('project field conflict recovery', () => {
  it('keeps conflict unresolved through additive apply, then converges on a corrected fresh snapshot', async () => {
    const store: Store = {
      fields: [
        {
          id: 'customer-specialists-text',
          name: 'Specialists',
          type: 'text',
          options: [],
          settings: { description: 'Owner maintained text field' },
        },
        {
          id: 'customer-priority',
          name: 'Priority',
          type: 'single_select',
          options: [
            { id: 'customer-p1', name: 'P1' },
            { id: 'customer-escalated', name: 'Escalated' },
          ],
          settings: { color: 'violet', description: 'Preserve custom field settings' },
        },
        { id: 'customer-segment', name: 'Customer Segment', type: 'text', options: [] },
      ],
      views: [
        {
          id: 'customer-hierarchy',
          name: 'Hierarchy',
          settings: { layout: 'board', groupBy: 'Customer Segment', filter: 'active' },
        },
        { id: 'customer-triage', name: 'Triage', settings: { sort: 'updated' } },
      ],
    };
    const before = structuredClone(store);

    const initial = await readProjectInventory(paginatedSource(store, 1), projectId);
    const initialPlan = planProjectAdditions(proposalInput, initial);
    expect(initialPlan.fields.Specialists).toEqual({
      status: 'conflict',
      id: 'customer-specialists-text',
      expectedType: 'multi_select',
      actualType: 'text',
    });
    expect(initialPlan.specialists).toEqual({ status: 'unresolved', missing: ['Security', 'QA'] });
    expect(initialPlan.operations).not.toContainEqual(
      expect.objectContaining({
        kind: 'create_field',
        field: expect.objectContaining({ name: 'Specialists' }),
      }),
    );
    expect(initialPlan.operations).not.toContainEqual(
      expect.objectContaining({ kind: 'create_option', fieldId: 'customer-specialists-text' }),
    );
    expect(initialPlan.operations).toHaveLength(13);
    applyProposedAdditions(store, initial);

    expect(store.fields.filter(({ name }) => name === 'Specialists')).toEqual([before.fields[0]]);
    expect(store.fields.find(({ id }) => id === 'customer-specialists-text')).toEqual(
      before.fields[0],
    );
    expect(store.fields.find(({ id }) => id === 'customer-priority')).toMatchObject({
      id: 'customer-priority',
      settings: before.fields[1]?.settings,
      options: [
        { id: 'customer-p1', name: 'P1' },
        { id: 'customer-escalated', name: 'Escalated' },
        { id: expect.any(String), name: 'P0' },
        { id: expect.any(String), name: 'P2' },
      ],
    });
    expect(store.views.find(({ id }) => id === 'customer-hierarchy')).toEqual(before.views[0]);
    expect(store.views.find(({ id }) => id === 'customer-triage')).toEqual(before.views[1]);

    const afterAdditions = await readProjectInventory(paginatedSource(store, 2), projectId);
    const stillConflicted = planProjectAdditions(proposalInput, afterAdditions);
    expect(stillConflicted.fields.Specialists.status).toBe('conflict');
    expect(stillConflicted.specialists).toEqual({
      status: 'unresolved',
      missing: ['Security', 'QA'],
    });
    expect(stillConflicted.operations).toEqual([]);

    // Model a later owner correction as an independent synthetic snapshot with new IDs.
    const corrected: Store = {
      fields: [
        ...store.fields.filter(({ name }) => name !== 'Specialists'),
        {
          id: 'corrected-specialists',
          name: 'Specialists',
          type: 'multi_select',
          options: [
            { id: 'fresh-security-option', name: 'Security' },
            { id: 'fresh-qa-option', name: 'QA' },
          ],
          settings: { description: 'Synthetic corrected field' },
        },
      ],
      views: structuredClone(store.views),
    };
    const correctedInventory = await readProjectInventory(paginatedSource(corrected, 3), projectId);
    const correctedPlan = planProjectAdditions(proposalInput, correctedInventory);
    expect(correctedPlan.fields.Specialists).toEqual({
      status: 'existing',
      id: 'corrected-specialists',
      options: { Security: 'fresh-security-option', QA: 'fresh-qa-option' },
    });
    expect(correctedPlan.specialists).toEqual({
      status: 'resolved',
      optionIds: ['fresh-security-option', 'fresh-qa-option'],
    });
    expect(correctedPlan.operations).toEqual([]);
    for (const name of viewNames) expect(correctedPlan.views[name]).toEqual(expect.any(String));

    const releaseInput = {
      projectId,
      itemIds: ['item-one'],
      assignments: [{ itemId: 'item-one', milestoneId: 'milestone-m4' }],
      field: { name: 'Release' as const, type: 'single_select' as const, options: ['M4'] },
    };
    const milestones = {
      projectId,
      complete: true as const,
      milestones: [{ id: 'milestone-m4', title: 'M4' }],
    };
    const releaseField = correctedInventory.fields.find(({ name }) => name === 'Release');
    expect(releaseField).toBeDefined();
    const readback = comparePlannerReleaseReadback(releaseInput, milestones, correctedInventory, [
      {
        projectId,
        itemId: 'item-one',
        fieldId: releaseField!.id,
        value: releaseField!.options.find(({ name }) => name === 'M4')!.id,
      },
    ]);
    expect(readback).toEqual({
      complete: true,
      verified: [
        {
          itemId: 'item-one',
          expected: releaseField!.options.find(({ name }) => name === 'M4')!.id,
          observed: releaseField!.options.find(({ name }) => name === 'M4')!.id,
        },
      ],
      missing: [],
      mismatches: [],
    });

    const finalPlan = planProjectAdditions(proposalInput, correctedInventory);
    expect(finalPlan.operations).toEqual([]);
    expect(finalPlan.specialists).toEqual(correctedPlan.specialists);
  });
});
