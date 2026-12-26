import { describe, expect, it } from 'vitest';
import {
  planProjectAdditions,
  type ExpectedField,
  type ProjectInventory,
} from '../src/project-additions.js';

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
const fields: ExpectedField[] = names.map((name) => ({
  name,
  type:
    name === 'Specialists' ? 'multi_select' : name === 'Readiness Note' ? 'text' : 'single_select',
  options: name === 'Specialists' ? ['Security', 'QA'] : name === 'Release' ? ['M1'] : [],
}));
const empty: ProjectInventory = { projectId: 'p', complete: true, fields: [], views: [] };
const plan = (inventory = empty) =>
  planProjectAdditions(
    { projectId: 'p', fields, milestone: 'M1', release: 'M1', specialists: ['Security', 'QA'] },
    inventory,
  );

describe('project additions', () => {
  it('plans missing fields and six views without inventing identities', () => {
    const result = plan();
    expect(result.operations.filter((op) => op.kind === 'create_field')).toHaveLength(8);
    expect(
      result.operations.filter((op) => op.kind === 'create_view').map((op) => op.name),
    ).toEqual([
      'Hierarchy',
      'Release Plan',
      'Status Board',
      'Ready Queue',
      'Blocked and Needs Input',
      'By Component',
    ]);
    expect(result.specialists).toEqual({ status: 'unresolved', missing: ['Security', 'QA'] });
  });

  it('reuses observed IDs, adds only missing options, and leaves customized views untouched', () => {
    const inventory: ProjectInventory = {
      ...empty,
      fields: [
        {
          name: 'Specialists',
          type: 'multi_select',
          id: 'f',
          options: [{ name: 'Security', id: 'o' }],
        },
      ],
      views: [{ name: 'Hierarchy', id: 'v', settings: { layout: 'custom' } }],
    };
    const before = structuredClone(inventory);
    const result = plan(inventory);
    expect(result.operations).toContainEqual({ kind: 'create_option', fieldId: 'f', name: 'QA' });
    expect(result.operations).not.toContainEqual({ kind: 'create_view', name: 'Hierarchy' });
    expect(result.views).toEqual({ Hierarchy: 'v' });
    expect(result.fields.Specialists).toEqual({
      status: 'existing',
      id: 'f',
      options: { Security: 'o' },
    });
    expect(result.specialists).toEqual({ status: 'unresolved', missing: ['QA'] });
    expect(inventory).toEqual(before);
    expect(plan(inventory)).toEqual(result);
  });

  it('converges on a later complete observation and resolves specialist option IDs', () => {
    const inventory: ProjectInventory = {
      ...empty,
      fields: fields.map((field, i) => ({
        ...field,
        id: `f${i}`,
        options: field.options.map((name, j) => ({ name, id: `o${i}-${j}` })),
      })),
      views: [
        'Hierarchy',
        'Release Plan',
        'Status Board',
        'Ready Queue',
        'Blocked and Needs Input',
        'By Component',
      ].map((name, i) => ({ name, id: `v${i}` })),
    };
    expect(plan(inventory).operations).toEqual([]);
    expect(plan(inventory).specialists).toEqual({
      status: 'resolved',
      optionIds: ['o7-0', 'o7-1'],
    });
  });

  it('leaves conflicting types unresolved and adds no options to them', () => {
    const result = plan({
      ...empty,
      fields: [{ name: 'Specialists', type: 'text', id: 'f', options: [] }],
    });
    expect(result.fields.Specialists).toEqual({
      status: 'conflict',
      id: 'f',
      expectedType: 'multi_select',
      actualType: 'text',
    });
    expect(result.operations.some((op) => op.kind === 'create_option' && op.fieldId === 'f')).toBe(
      false,
    );
    expect(result.specialists.status).toBe('unresolved');
  });

  it('rejects ambiguous IDs, names, incomplete or mismatched inventories and mismatched releases', () => {
    const field = { name: 'Other', type: 'text' as const, id: 'same', options: [] };
    for (const inventory of [
      { ...empty, complete: false },
      { ...empty, projectId: 'other' },
      { ...empty, fields: [field, { ...field, name: 'Another' }] },
      {
        ...empty,
        views: [
          { name: 'a', id: 'same' },
          { name: 'b', id: 'same' },
        ],
      },
      { ...empty, fields: [field, { ...field, id: 'different' }] },
      {
        ...empty,
        fields: [
          {
            ...field,
            options: [
              { name: 'a', id: 'x' },
              { name: 'a', id: 'y' },
            ],
          },
        ],
      },
    ])
      expect(() => plan(inventory as ProjectInventory)).toThrow();
    expect(() =>
      planProjectAdditions(
        { projectId: 'p', fields, milestone: 'M1', release: 'M2', specialists: [] },
        empty,
      ),
    ).toThrow();
  });

  it('rejects inventory fields, options and views that reuse the Project ID', () => {
    for (const inventory of [
      {
        ...empty,
        fields: [{ name: 'Other', type: 'text' as const, id: 'p', options: [] }],
      },
      {
        ...empty,
        fields: [
          {
            name: 'Specialists',
            type: 'multi_select' as const,
            id: 'f7',
            options: [
              { name: 'Security', id: 'p' },
              { name: 'QA', id: 'o7-1' },
            ],
          },
        ],
      },
      {
        ...empty,
        views: [{ name: 'Hierarchy', id: 'p' }],
      },
    ])
      expect(() => plan(inventory)).toThrow('invalid or duplicate inventory ID');
  });

  it('represents text specialists without ambiguity and rejects multi-value single selection', () => {
    const textFields = fields.map((field) =>
      field.name === 'Specialists' ? { ...field, type: 'text' as const, options: [] } : field,
    );
    const inventory: ProjectInventory = {
      ...empty,
      fields: [{ name: 'Specialists', type: 'text', id: 'f', options: [] }],
    };
    expect(
      planProjectAdditions(
        {
          projectId: 'p',
          fields: textFields,
          milestone: 'M1',
          release: 'M1',
          specialists: ['A, B', 'C'],
        },
        inventory,
      ).specialists,
    ).toEqual({ status: 'resolved', text: '["A, B","C"]' });
    const singleFields = fields.map((field) =>
      field.name === 'Specialists' ? { ...field, type: 'single_select' as const } : field,
    );
    const singleInventory: ProjectInventory = {
      ...empty,
      fields: [
        {
          name: 'Specialists',
          type: 'single_select',
          id: 'f',
          options: [
            { name: 'Security', id: 'a' },
            { name: 'QA', id: 'b' },
          ],
        },
      ],
    };
    expect(
      planProjectAdditions(
        {
          projectId: 'p',
          fields: singleFields,
          milestone: 'M1',
          release: 'M1',
          specialists: ['Security', 'QA'],
        },
        singleInventory,
      ).specialists.status,
    ).toBe('unresolved');
  });
});
