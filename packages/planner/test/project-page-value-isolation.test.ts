import { describe, expect, it } from 'vitest';
import { planProjectAdditions, type ExpectedField } from '../src/project-additions.js';
import {
  readProjectInventory,
  type ProjectInventoryPage,
  type ProjectOptionsPage,
  type ProjectInventorySource,
} from '../src/project-inventory-reader.js';

const expectedFields: ExpectedField[] = [
  { name: 'Level', type: 'single_select', options: [] },
  { name: 'Component', type: 'single_select', options: [] },
  { name: 'Priority', type: 'single_select', options: [] },
  { name: 'Readiness', type: 'single_select', options: [] },
  { name: 'Readiness Note', type: 'text', options: [] },
  { name: 'Size', type: 'single_select', options: [] },
  { name: 'Release', type: 'single_select', options: ['M1'] },
  { name: 'Specialists', type: 'multi_select', options: ['Security', 'QA'] },
];

const plan = (inventory: Parameters<typeof planProjectAdditions>[1]) =>
  planProjectAdditions(
    {
      projectId: 'project',
      fields: expectedFields,
      milestone: 'M1',
      release: 'M1',
      specialists: ['Security', 'QA'],
    },
    inventory,
  );

function page<T>(
  nodes: T[],
  hasNextPage = false,
  endCursor: string | null = null,
): ProjectInventoryPage<T> {
  return { projectId: 'project', nodes, hasNextPage, endCursor };
}

function optionsPage(
  fieldId: string,
  nodes: { id: string; name: string }[],
  hasNextPage = false,
  endCursor: string | null = null,
): ProjectOptionsPage {
  return { ...page(nodes, hasNextPage, endCursor), fieldId };
}

function emptySource(overrides: Partial<ProjectInventorySource> = {}): ProjectInventorySource {
  return {
    async readProject(projectId) {
      return { id: projectId };
    },
    async readFields() {
      return page([]);
    },
    async readOptions(_projectId, fieldId) {
      return optionsPage(fieldId, []);
    },
    async readViews() {
      return page([]);
    },
    ...overrides,
  };
}

describe('Project inventory page value isolation', () => {
  it('captures a reused field row before the next fields page mutates it', async () => {
    const row = { id: 'field-first', name: 'Specialists', type: 'multi_select' };
    const source = emptySource({
      async readFields(_projectId, after) {
        if (after === null) return page([row], true, 'next-fields');
        row.id = 'field-next';
        row.name = 'Release';
        row.type = 'single_select';
        return page([]);
      },
      async readOptions(_projectId, fieldId) {
        return optionsPage(fieldId, [
          { id: `${fieldId}-security`, name: 'Security' },
          { id: `${fieldId}-qa`, name: 'QA' },
        ]);
      },
    });

    const inventory = await readProjectInventory(source, 'project');

    expect(inventory.fields).toEqual([
      {
        id: 'field-first',
        name: 'Specialists',
        type: 'multi_select',
        options: [
          { id: 'field-first-security', name: 'Security' },
          { id: 'field-first-qa', name: 'QA' },
        ],
      },
    ]);
  });

  it('keeps an option request bound to the field ID captured before the async call', async () => {
    const field = { id: 'field-original', name: 'Specialists', type: 'multi_select' };
    const source = emptySource({
      async readFields() {
        return page([field]);
      },
      async readOptions(_projectId, fieldId) {
        field.id = 'field-mutated-during-options';
        return optionsPage(fieldId, [{ id: 'option-security', name: 'Security' }]);
      },
    });

    const inventory = await readProjectInventory(source, 'project');

    expect(inventory.fields[0]).toMatchObject({ id: 'field-original', name: 'Specialists' });
    expect(plan(inventory).fields.Specialists).toMatchObject({ id: 'field-original' });
  });

  it('captures reused option rows at each page and retains existing options in the additive proposal', async () => {
    const option = { id: 'option-security', name: 'Security' };
    const field = { id: 'field-specialists', name: 'Specialists', type: 'multi_select' };
    const source = emptySource({
      async readFields() {
        return page([field]);
      },
      async readOptions(_projectId, fieldId, after) {
        if (after === null) return optionsPage(fieldId, [option], true, 'next-options');
        option.id = 'option-qa';
        option.name = 'QA';
        return optionsPage(fieldId, [option]);
      },
    });

    const inventory = await readProjectInventory(source, 'project');
    const beforePlan = structuredClone(inventory);
    const proposal = plan(inventory);

    expect(inventory.fields[0]?.options).toEqual([
      { id: 'option-security', name: 'Security' },
      { id: 'option-qa', name: 'QA' },
    ]);
    expect(proposal.fields.Specialists).toEqual({
      status: 'existing',
      id: 'field-specialists',
      options: { Security: 'option-security', QA: 'option-qa' },
    });
    expect(proposal.operations).not.toContainEqual({
      kind: 'create_option',
      fieldId: 'field-specialists',
      name: 'Security',
    });
    expect(inventory).toEqual(beforePlan);
  });

  it('retains opaque view settings by reference without changing them', async () => {
    const settings = { layout: 'custom', opaque: { nested: ['kept'] } };
    const view = { id: 'view-hierarchy', name: 'Hierarchy', settings };
    const source = emptySource({
      async readViews() {
        return page([view]);
      },
    });

    const inventory = await readProjectInventory(source, 'project');
    const proposal = plan(inventory);

    expect(inventory.views[0]?.settings).toBe(settings);
    expect(settings).toEqual({ layout: 'custom', opaque: { nested: ['kept'] } });
    expect(proposal.operations).not.toContainEqual({ kind: 'create_view', name: 'Hierarchy' });
  });

  it('rejects mismatched option pages before retaining their rows', async () => {
    const source = emptySource({
      async readFields() {
        return page([{ id: 'field-specialists', name: 'Specialists', type: 'multi_select' }]);
      },
      async readOptions(_projectId, fieldId) {
        return optionsPage(`${fieldId}-other`, [{ id: 'option-security', name: 'Security' }]);
      },
    });

    await expect(readProjectInventory(source, 'project')).rejects.toThrow(
      'mismatched Project field options page',
    );
  });
});
