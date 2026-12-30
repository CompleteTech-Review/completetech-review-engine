import { describe, expect, it } from 'vitest';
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

const projectId = 'customer-project';
const expectedFields: ExpectedField[] = [
  { name: 'Level', type: 'single_select', options: ['Initiative', 'Epic', 'Task'] },
  { name: 'Component', type: 'single_select', options: ['API', 'Web'] },
  { name: 'Priority', type: 'single_select', options: ['P0', 'P1', 'P2'] },
  { name: 'Readiness', type: 'single_select', options: ['Ready', 'Blocked'] },
  { name: 'Readiness Note', type: 'text', options: [] },
  { name: 'Size', type: 'single_select', options: ['S', 'M', 'L'] },
  { name: 'Release', type: 'single_select', options: ['M4'] },
  { name: 'Specialists', type: 'multi_select', options: ['Security', 'QA'] },
];
const defaultViews = [
  'Hierarchy',
  'Release Plan',
  'Status Board',
  'Ready Queue',
  'Blocked and Needs Input',
  'By Component',
] as const;
const input = {
  projectId,
  fields: expectedFields,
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

function page<T>(
  nodes: readonly T[],
  hasNextPage: boolean,
  endCursor: string | null,
): ProjectInventoryPage<T> {
  return { projectId, nodes, hasNextPage, endCursor };
}

function optionsPage<T>(
  nodes: readonly T[],
  fieldId: string,
  hasNextPage: boolean,
  endCursor: string | null,
) {
  return { ...page(nodes, hasNextPage, endCursor), fieldId };
}

function sourceFor(store: Store, pageSize: number): ProjectInventorySource {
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
      const result = slice(field.options, after);
      return optionsPage(result.nodes, fieldId, result.hasNextPage, result.endCursor);
    },
    async readViews(_id, after) {
      return slice(store.views, after);
    },
  };
}

function applyAdditions(store: Store, inventory: ProjectInventory): void {
  let nextId = 1;
  const id = () => `synthetic-${nextId++}`;
  const result = planProjectAdditions(input, inventory);
  for (const operation of result.operations) {
    if (operation.kind === 'create_field') {
      store.fields.push({
        id: id(),
        name: operation.field.name,
        type: operation.field.type,
        options: operation.field.options.map((name) => ({ id: id(), name })),
      });
    } else if (operation.kind === 'create_option') {
      const field = store.fields.find(({ id: fieldId }) => fieldId === operation.fieldId);
      if (!field) throw new Error(`unknown field ${operation.fieldId}`);
      field.options.push({ id: id(), name: operation.name });
    } else {
      store.views.push({ id: id(), name: operation.name, settings: { layout: 'table' } });
    }
  }
}

describe('Project additions readback integration', () => {
  it('applies additions in memory and converges through a differently paginated readback', async () => {
    const store: Store = {
      fields: [
        {
          id: 'customer-priority',
          name: 'Priority',
          type: 'single_select',
          options: [
            { id: 'customer-p1', name: 'P1' },
            { id: 'customer-custom', name: 'Escalated' },
          ],
          settings: { color: 'violet', description: 'Customer maintained' },
        },
        {
          id: 'customer-specialists',
          name: 'Specialists',
          type: 'multi_select',
          options: [{ id: 'customer-security', name: 'Security' }],
          settings: { description: 'Keep existing assignments' },
        },
        {
          id: 'customer-field',
          name: 'Customer Segment',
          type: 'text',
          options: [],
          settings: { visible: false },
        },
      ],
      views: [
        {
          id: 'customer-view',
          name: 'Hierarchy',
          settings: { layout: 'board', groupBy: 'Customer Segment', filter: 'active' },
        },
        {
          id: 'customer-triage',
          name: 'Triage',
          settings: { layout: 'table', sort: 'updated' },
        },
      ],
    };
    const before = structuredClone(store);
    const first = await readProjectInventory(sourceFor(store, 2), projectId);
    const firstPlan = planProjectAdditions(input, first);
    expect(firstPlan.operations).toContainEqual({
      kind: 'create_option',
      fieldId: 'customer-specialists',
      name: 'QA',
    });
    expect(firstPlan.operations).not.toContainEqual({ kind: 'create_view', name: 'Hierarchy' });
    expect(firstPlan.operations.filter(({ kind }) => kind === 'create_view')).toHaveLength(5);

    applyAdditions(store, first);
    const priorityAfter = store.fields.find(({ id }) => id === 'customer-priority');
    expect(priorityAfter).toMatchObject({
      id: 'customer-priority',
      name: 'Priority',
      type: 'single_select',
      settings: before.fields[0]?.settings,
    });
    expect(priorityAfter?.options.slice(0, 2)).toEqual([
      { id: 'customer-p1', name: 'P1' },
      { id: 'customer-custom', name: 'Escalated' },
    ]);
    expect(priorityAfter?.options).toHaveLength(4);
    expect(store.fields.find(({ id }) => id === 'customer-specialists')?.settings).toEqual(
      before.fields[1]?.settings,
    );
    expect(store.views.find(({ id }) => id === 'customer-view')).toEqual(before.views[0]);
    expect(store.views.find(({ id }) => id === 'customer-triage')).toEqual(before.views[1]);

    const readback = await readProjectInventory(sourceFor(store, 1), projectId);
    const secondPlan = planProjectAdditions(input, readback);
    expect(secondPlan.operations).toEqual([]);
    expect(secondPlan.fields.Specialists).toMatchObject({
      status: 'existing',
      id: 'customer-specialists',
      options: { Security: 'customer-security' },
    });
    expect(secondPlan.specialists).toEqual({
      status: 'resolved',
      optionIds: ['customer-security', expect.any(String)],
    });
    expect(secondPlan.views.Hierarchy).toBe('customer-view');
    for (const name of defaultViews) expect(secondPlan.views[name]).toEqual(expect.any(String));
    expect(readback.fields.find(({ name }) => name === 'Priority')).toEqual({
      id: 'customer-priority',
      name: 'Priority',
      type: 'single_select',
      options: [
        { id: 'customer-p1', name: 'P1' },
        { id: 'customer-custom', name: 'Escalated' },
        { id: expect.any(String), name: 'P0' },
        { id: expect.any(String), name: 'P2' },
      ],
    });
    expect(readback.views.find(({ id }) => id === 'customer-view')?.settings).toEqual(
      before.views[0]?.settings,
    );
  });

  it('does not plan from incomplete pages or replace an incompatible existing field', async () => {
    const inventory: ProjectInventory = {
      projectId,
      complete: true,
      fields: [{ id: 'wrong-specialists', name: 'Specialists', type: 'text', options: [] }],
      views: [],
    };
    const conflict = planProjectAdditions(input, inventory);
    expect(conflict.fields.Specialists).toEqual({
      status: 'conflict',
      id: 'wrong-specialists',
      expectedType: 'multi_select',
      actualType: 'text',
    });
    expect(conflict.operations).not.toContainEqual(
      expect.objectContaining({
        kind: 'create_field',
        field: expect.objectContaining({ name: 'Specialists' }),
      }),
    );
    expect(conflict.operations).not.toContainEqual(
      expect.objectContaining({ kind: 'create_option', fieldId: 'wrong-specialists' }),
    );

    const store: Store = {
      fields: Array.from({ length: 3 }, (_, index) => ({
        id: `existing-${index}`,
        name: `Unrelated ${index}`,
        type: 'text',
        options: [],
      })),
      views: [],
    };
    await expect(
      readProjectInventory(sourceFor(store, 1), projectId, { maxPages: 2 }),
    ).rejects.toThrow('pagination exceeded its page bound');
  });

  it('does not pass a mismatched nested page to the planner as a complete inventory', async () => {
    const store: Store = {
      fields: [
        {
          id: 'customer-specialists',
          name: 'Specialists',
          type: 'multi_select',
          options: [
            { id: 'customer-security', name: 'Security' },
            { id: 'customer-qa', name: 'QA' },
          ],
        },
      ],
      views: [],
    };
    const validSource = sourceFor(store, 1);
    const mismatched: ProjectInventorySource = {
      ...validSource,
      async readOptions(id, fieldId, after) {
        const result = await validSource.readOptions(id, fieldId, after);
        return after === null ? result : { ...result, fieldId: 'different-field' };
      },
    };
    let plannerCalled = false;
    try {
      const inventory = await readProjectInventory(mismatched, projectId);
      plannerCalled = true;
      planProjectAdditions(input, inventory);
    } catch {
      // A rejected read must not yield a complete inventory for planning.
    }
    expect(plannerCalled).toBe(false);
  });
});
