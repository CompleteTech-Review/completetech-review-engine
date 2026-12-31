import { describe, expect, it } from 'vitest';
import {
  planProjectAdditions,
  type ExpectedField,
  type ProjectInventory,
} from '../src/project-additions.js';
import { verifyProjectOptionPreservation } from '../src/project-option-preservation.js';

const projectId = 'project';
const expectedFields: ExpectedField[] = [
  { name: 'Level', type: 'single_select', options: ['Initiative'] },
  { name: 'Component', type: 'single_select', options: [] },
  { name: 'Priority', type: 'single_select', options: ['P1', 'P2'] },
  { name: 'Readiness', type: 'single_select', options: ['Ready'] },
  { name: 'Readiness Note', type: 'text', options: [] },
  { name: 'Size', type: 'single_select', options: ['M'] },
  { name: 'Release', type: 'single_select', options: ['M4'] },
  { name: 'Specialists', type: 'multi_select', options: ['Planner'] },
];
const empty: ProjectInventory = { projectId, complete: true, fields: [], views: [] };
const field = (
  id: string,
  name: string,
  type: string,
  options: { id: string; name: string }[] = [],
) => ({
  id,
  name,
  type,
  options,
});
const planFor = (inventory: ProjectInventory) =>
  planProjectAdditions(
    { projectId, fields: expectedFields, milestone: 'M4', release: 'M4', specialists: [] },
    inventory,
  );

describe('Project field and option preservation', () => {
  it('accepts unrelated customer additions, reordered pages, and resolves every proposal once', () => {
    const before: ProjectInventory = {
      ...empty,
      fields: [
        field('priority', 'Priority', 'single_select', [{ id: 'p1', name: 'P1' }]),
        field('customer', 'Customer Flag', 'text'),
      ],
    };
    const proposals = planFor(before).operations;
    const after: ProjectInventory = {
      ...empty,
      fields: [
        field('specialists', 'Specialists', 'multi_select', [
          { id: 'opt-planner', name: 'Planner' },
        ]),
        field('priority', 'Priority', 'single_select', [
          { id: 'p2', name: 'P2' },
          { id: 'p1', name: 'P1' },
        ]),
        field('customer-added', 'Customer Added', 'text'),
        field('customer', 'Customer Flag', 'text'),
        field('readiness', 'Readiness', 'single_select', [{ id: 'opt-ready', name: 'Ready' }]),
        field('level', 'Level', 'single_select', [{ id: 'opt-initiative', name: 'Initiative' }]),
        field('release', 'Release', 'single_select', [{ id: 'opt-m4', name: 'M4' }]),
        field('size', 'Size', 'single_select', [{ id: 'opt-m', name: 'M' }]),
        field('component', 'Component', 'single_select'),
        field('note', 'Readiness Note', 'text'),
      ],
    };
    const result = verifyProjectOptionPreservation(before, after, proposals);
    expect(result).toMatchObject({
      status: 'verified',
      discrepancies: [],
      fields: { Specialists: 'specialists' },
      options: { Specialists: { Planner: 'opt-planner' } },
    });
    expect(planFor(after).operations.filter(({ kind }) => kind !== 'create_view')).toEqual([]);
  });

  it('reports same-name field replacement, renamed options, and options swapped between fields', () => {
    const before: ProjectInventory = {
      ...empty,
      fields: [
        field('priority', 'Priority', 'single_select', [{ id: 'p1', name: 'P1' }]),
        field('readiness', 'Readiness', 'single_select', [{ id: 'ready', name: 'Ready' }]),
        field('customer', 'Customer Flag', 'text'),
      ],
    };
    const after: ProjectInventory = {
      ...empty,
      fields: [
        field('replacement', 'Customer Flag', 'text'),
        field('priority', 'Priority', 'single_select'),
        field('readiness', 'Readiness', 'single_select', [
          { id: 'ready', name: 'Ready' },
          { id: 'p1', name: 'Urgent' },
        ]),
        field('customer', 'Customer Flag (old)', 'text'),
      ],
    };
    const result = verifyProjectOptionPreservation(before, after, []);
    expect(result.status).toBe('conflicts');
    expect(result.discrepancies).toEqual(
      expect.arrayContaining([
        { kind: 'field_replaced', fieldId: 'customer', name: 'Customer Flag' },
        { kind: 'field_renamed', fieldId: 'customer', name: 'Customer Flag' },
        { kind: 'option_renamed', optionId: 'p1', fieldId: 'priority', name: 'P1' },
        { kind: 'option_moved', optionId: 'p1', fieldId: 'priority', name: 'P1' },
      ]),
    );
  });

  it('distinguishes incomplete or ambiguous evidence from a verified readback', () => {
    const before: ProjectInventory = {
      ...empty,
      fields: [field('priority', 'Priority', 'single_select', [{ id: 'p1', name: 'P1' }])],
    };
    expect(
      verifyProjectOptionPreservation(
        before,
        { ...empty, complete: false } as unknown as ProjectInventory,
        [],
      ),
    ).toEqual({ status: 'incomplete', discrepancies: [{ kind: 'observation_incomplete' }] });
    const duplicate: ProjectInventory = {
      ...empty,
      fields: [field('a', 'Priority', 'single_select'), field('b', 'Priority', 'single_select')],
    };
    expect(verifyProjectOptionPreservation(before, duplicate, []).status).toBe('incomplete');
  });

  it('verifies a successful second pass with no field or option proposals', () => {
    const converged: ProjectInventory = {
      ...empty,
      fields: expectedFields.map((item) =>
        field(
          item.name.toLowerCase().replaceAll(' ', '-'),
          item.name,
          item.type,
          item.options.map((name) => ({ id: `${item.name}-${name}`, name })),
        ),
      ),
    };
    const proposals = planFor(converged).operations;
    expect(proposals.filter(({ kind }) => kind !== 'create_view')).toEqual([]);
    expect(verifyProjectOptionPreservation(converged, converged, proposals)).toEqual({
      status: 'verified',
      discrepancies: [],
      fields: Object.fromEntries(converged.fields.map((item) => [item.name, item.id])),
      options: Object.fromEntries(
        converged.fields.map((item) => [
          item.name,
          Object.fromEntries(item.options.map((option) => [option.name, option.id])),
        ]),
      ),
    });
  });
});
