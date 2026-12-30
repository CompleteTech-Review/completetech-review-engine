import { describe, expect, it } from 'vitest';
import { planProjectAdditions, type ExpectedField } from '../src/project-additions.js';
import {
  readProjectInventory,
  type ProjectInventoryPage,
  type ProjectOptionsPage,
  type ProjectInventorySource,
} from '../src/project-inventory-reader.js';

const names = [
  'Level',
  'Component',
  'Priority',
  'Readiness',
  'Readiness Note',
  'Size',
  'Release',
  'Specialists',
] as const;
const expectedFields: ExpectedField[] = names.map((name) => ({
  name,
  type:
    name === 'Specialists' ? 'multi_select' : name === 'Readiness Note' ? 'text' : 'single_select',
  options: name === 'Specialists' ? ['Security', 'QA'] : name === 'Release' ? ['M1'] : [],
}));
const proposal = (inventory: Parameters<typeof planProjectAdditions>[1]) =>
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
  projectId: string,
  nodes: T[],
  hasNextPage = false,
  endCursor: string | null = null,
): ProjectInventoryPage<T> {
  return { projectId, nodes, hasNextPage, endCursor };
}

function optionsPage<T extends Readonly<{ id: string; name: string }>>(
  projectId: string,
  fieldId: string,
  nodes: T[],
  hasNextPage = false,
  endCursor: string | null = null,
): ProjectOptionsPage {
  return { ...page(projectId, nodes, hasNextPage, endCursor), fieldId };
}

function sourceWith(data: { suffix: string; optionPages?: boolean }): ProjectInventorySource {
  return {
    async readProject(projectId) {
      return { id: projectId };
    },
    async readFields(projectId, after) {
      if (after) return page(projectId, []);
      return page(projectId, [
        { id: `specialists-${data.suffix}`, name: 'Specialists', type: 'multi_select' },
      ]);
    },
    async readOptions(projectId, fieldId, after) {
      expect(fieldId).toBe(`specialists-${data.suffix}`);
      if (data.optionPages) {
        if (!after)
          return optionsPage(
            projectId,
            fieldId,
            [{ id: `security-${data.suffix}`, name: 'Security' }],
            true,
            'options-next',
          );
        return optionsPage(
          projectId,
          fieldId,
          data.suffix === 'fresh' ? [{ id: `qa-${data.suffix}`, name: 'QA' }] : [],
        );
      }
      return optionsPage(projectId, fieldId, [{ id: `security-${data.suffix}`, name: 'Security' }]);
    },
    async readViews(projectId) {
      return page(projectId, [
        { id: `view-${data.suffix}`, name: 'Hierarchy', settings: { layout: 'custom' } },
      ]);
    },
  };
}

describe('Project inventory reader', () => {
  it('refreshes identities on consecutive reads and follows nested options to the final page', async () => {
    const first = await readProjectInventory(
      sourceWith({ suffix: 'old', optionPages: true }),
      'project',
    );
    const second = await readProjectInventory(
      sourceWith({ suffix: 'fresh', optionPages: true }),
      'project',
    );
    const firstPlan = proposal(first);
    const secondPlan = proposal(second);

    expect(first.fields[0]?.id).toBe('specialists-old');
    expect(second.fields[0]?.id).toBe('specialists-fresh');
    expect(secondPlan.fields.Specialists).toEqual({
      status: 'existing',
      id: 'specialists-fresh',
      options: { Security: 'security-fresh', QA: 'qa-fresh' },
    });
    expect(firstPlan.operations).toContainEqual({
      kind: 'create_option',
      fieldId: 'specialists-old',
      name: 'QA',
    });
    expect(secondPlan.operations.some((operation) => operation.kind === 'create_option')).toBe(
      false,
    );
    expect(secondPlan.operations).not.toContainEqual({ kind: 'create_view', name: 'Hierarchy' });
    expect(secondPlan.views).toEqual({ Hierarchy: 'view-fresh' });
  });

  it('rejects repeated cursors, identity changes, and page exhaustion', async () => {
    const repeated: ProjectInventorySource = {
      ...sourceWith({ suffix: 'x' }),
      async readFields(projectId, after) {
        return page(projectId, [], true, after ? 'cursor-1' : 'cursor-1');
      },
    };
    await expect(readProjectInventory(repeated, 'project')).rejects.toThrow('repeated or missing');

    const changed: ProjectInventorySource = {
      ...sourceWith({ suffix: 'x' }),
      async readViews() {
        return page('other-project', []);
      },
    };
    await expect(readProjectInventory(changed, 'project')).rejects.toThrow('mismatched Project');

    const endless: ProjectInventorySource = {
      ...sourceWith({ suffix: 'x' }),
      async readViews(projectId, after) {
        const n = after === null ? 1 : Number(after) + 1;
        return page(projectId, [], true, String(n));
      },
    };
    await expect(readProjectInventory(endless, 'project', { maxPages: 2 })).rejects.toThrow(
      'page bound',
    );
  });

  it('keeps same-named options bound to their requested fields', async () => {
    const source: ProjectInventorySource = {
      ...sourceWith({ suffix: 'x' }),
      async readFields(projectId) {
        return page(projectId, [
          { id: 'field-a', name: 'A', type: 'single_select' },
          { id: 'field-b', name: 'B', type: 'single_select' },
        ]);
      },
      async readOptions(projectId, fieldId) {
        return optionsPage(projectId, fieldId, [{ id: `option-${fieldId}`, name: 'Shared' }]);
      },
    };
    const inventory = await readProjectInventory(source, 'project');
    expect(inventory.fields.map(({ options }) => options)).toEqual([
      [{ id: 'option-field-a', name: 'Shared' }],
      [{ id: 'option-field-b', name: 'Shared' }],
    ]);
  });

  it('rejects an options page bound to a different field, including on later pages', async () => {
    const wrongLaterPage: ProjectInventorySource = {
      ...sourceWith({ suffix: 'x' }),
      async readOptions(projectId, fieldId, after) {
        if (!after)
          return optionsPage(
            projectId,
            fieldId,
            [{ id: 'security', name: 'Security' }],
            true,
            'next',
          );
        return optionsPage(projectId, 'another-field', [{ id: 'qa', name: 'QA' }]);
      },
    };
    await expect(readProjectInventory(wrongLaterPage, 'project')).rejects.toThrow(
      'mismatched Project field options page',
    );

    const missingBinding: ProjectInventorySource = {
      ...sourceWith({ suffix: 'x' }),
      async readOptions(projectId, _fieldId) {
        return {
          ...page(projectId, [{ id: 'security', name: 'Security' }]),
          fieldId: undefined,
        } as unknown as ProjectOptionsPage;
      },
    };
    await expect(readProjectInventory(missingBinding, 'project')).rejects.toThrow(
      'mismatched Project field options page',
    );
  });

  it('honors cancellation before starting and between source calls', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop now'));
    const source = sourceWith({ suffix: 'x' });
    await expect(
      readProjectInventory(source, 'project', { signal: controller.signal }),
    ).rejects.toThrow('stop now');

    const duringRead = new AbortController();
    const cancelling: ProjectInventorySource = {
      ...source,
      async readProject(projectId) {
        duringRead.abort(new Error('cancelled during read'));
        return { id: projectId };
      },
    };
    await expect(
      readProjectInventory(cancelling, 'project', { signal: duringRead.signal }),
    ).rejects.toThrow('cancelled during read');
  });

  it('rejects changed root Project identity and duplicate identities before returning a snapshot', async () => {
    const changed: ProjectInventorySource = {
      ...sourceWith({ suffix: 'x' }),
      async readProject() {
        return { id: 'other-project' };
      },
    };
    await expect(readProjectInventory(changed, 'project')).rejects.toThrow(
      'Project identity changed',
    );

    const duplicate: ProjectInventorySource = {
      ...sourceWith({ suffix: 'x' }),
      async readViews(projectId) {
        return page(projectId, [{ id: 'specialists-x', name: 'Hierarchy' }]);
      },
    };
    const inventory = await readProjectInventory(duplicate, 'project');
    expect(() => proposal(inventory)).toThrow('duplicate inventory ID');
  });
});
