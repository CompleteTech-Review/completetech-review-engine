import { describe, expect, it } from 'vitest';
import {
  planProjectAdditions,
  type ExpectedField,
  type ProjectInventory,
} from '../src/project-additions.js';
import { verifyDefaultViewPreservation } from '../src/default-view-preservation.js';

const projectId = 'project';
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
const empty: ProjectInventory = { projectId, complete: true, fields: [], views: [] };
const planFor = (inventory: ProjectInventory) =>
  planProjectAdditions(
    { projectId, fields: expectedFields, milestone: 'M4', release: 'M4', specialists: [] },
    inventory,
  );
const view = (id: string, name: string, settings?: unknown) => ({ id, name, settings });

describe('default Project view preservation', () => {
  it('accepts reordered complete readback, unrelated additions, and a converged second pass', () => {
    const before: ProjectInventory = {
      ...empty,
      views: [
        view('existing-board', 'Customer Board', { filters: { state: 'open', owner: 'team' } }),
        view('existing-list', 'Triage', { layout: 'table' }),
      ],
    };
    const proposals = planFor(before).operations;
    const after: ProjectInventory = {
      ...empty,
      views: [
        view('new-by-component', 'By Component', { layout: 'table' }),
        view('unrelated-new-view', 'Later', { layout: 'roadmap' }),
        view('existing-list', 'Triage', { layout: 'table' }),
        view('new-hierarchy', 'Hierarchy', { layout: 'board' }),
        view('existing-board', 'Customer Board', { filters: { owner: 'team', state: 'open' } }),
        view('new-ready', 'Ready Queue', { layout: 'table' }),
        view('new-release', 'Release Plan', { layout: 'roadmap' }),
        view('new-status', 'Status Board', { layout: 'board' }),
        view('new-blocked', 'Blocked and Needs Input', { layout: 'table' }),
      ],
    };
    expect(verifyDefaultViewPreservation(before, after, proposals)).toEqual({
      status: 'verified',
      discrepancies: [],
    });
    expect(planFor(after).operations.filter(({ kind }) => kind === 'create_view')).toEqual([]);
  });

  it('reports replacement, rename, disappearance, changed settings, and absent proposals without values', () => {
    const before: ProjectInventory = {
      ...empty,
      views: [
        view('replace-me', 'Hierarchy', { layout: 'board', secret: 'before' }),
        view('rename-me', 'Customer Queue', { layout: 'table' }),
        view('disappear-me', 'Personal View', { layout: 'table' }),
        view('change-me', 'Release Plan', { layout: 'table', sort: 'old' }),
      ],
    };
    const after: ProjectInventory = {
      ...empty,
      views: [
        view('replacement', 'Hierarchy', { layout: 'table' }),
        view('rename-me', 'Renamed Queue', { layout: 'table' }),
        view('change-me', 'Release Plan', { sort: 'new', layout: 'table' }),
      ],
    };
    const result = verifyDefaultViewPreservation(before, after, planFor(before).operations);
    expect(result.status).toBe('discrepancies');
    expect(result.discrepancies).toEqual(
      expect.arrayContaining([
        { kind: 'replaced', viewId: 'replace-me', name: 'Hierarchy' },
        { kind: 'renamed', viewId: 'rename-me', name: 'Customer Queue' },
        { kind: 'disappeared', viewId: 'disappear-me', name: 'Personal View' },
        { kind: 'settings_changed', viewId: 'change-me', name: 'Release Plan' },
        { kind: 'proposed_view_missing', name: 'Status Board' },
        { kind: 'proposed_view_missing', name: 'Ready Queue' },
        { kind: 'proposed_view_missing', name: 'Blocked and Needs Input' },
        { kind: 'proposed_view_missing', name: 'By Component' },
      ]),
    );
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain('before');
  });

  it('does not claim preservation for unknown, missing, or oversized settings', () => {
    const before: ProjectInventory = {
      ...empty,
      views: [
        view('unknown', 'Unknown', undefined),
        view('bounded', 'Bounded', { layout: 'table' }),
      ],
    };
    const after: ProjectInventory = {
      ...empty,
      views: [
        view('unknown', 'Unknown', undefined),
        view('bounded', 'Bounded', { layout: 'table', payload: 'x'.repeat(17_000) }),
      ],
    };
    expect(verifyDefaultViewPreservation(before, after, []).discrepancies).toEqual([
      { kind: 'settings_unverified', viewId: 'unknown', name: 'Unknown' },
      { kind: 'settings_unverified', viewId: 'bounded', name: 'Bounded' },
    ]);
  });

  it('rejects unsupported values and sparse arrays, including nested holes', () => {
    const nestedSparse: unknown[] = [];
    nestedSparse[1] = null;
    const sparse: unknown[] = [];
    sparse[1] = null;
    const before: ProjectInventory = {
      ...empty,
      views: [
        view('sparse-top', 'Sparse Top', [null]),
        view('sparse-nested', 'Sparse Nested', { filters: [null] }),
        view('undefined-value', 'Undefined Value', { field: undefined }),
      ],
    } as ProjectInventory;
    const after: ProjectInventory = {
      ...empty,
      views: [
        view('sparse-top', 'Sparse Top', sparse),
        view('sparse-nested', 'Sparse Nested', { filters: [nestedSparse] }),
        view('undefined-value', 'Undefined Value', { field: null }),
      ],
    } as ProjectInventory;

    const result = verifyDefaultViewPreservation(before, after, []);
    expect(result.discrepancies).toEqual([
      { kind: 'settings_unverified', viewId: 'sparse-top', name: 'Sparse Top' },
      { kind: 'settings_unverified', viewId: 'sparse-nested', name: 'Sparse Nested' },
      { kind: 'settings_unverified', viewId: 'undefined-value', name: 'Undefined Value' },
    ]);
    expect(JSON.stringify(result)).not.toContain('filters');
    expect(JSON.stringify(result)).not.toContain('field');
  });

  it('counts UTF-8 bytes and preserves explicit nulls, object key insensitivity, and array order', () => {
    const before: ProjectInventory = {
      ...empty,
      views: [
        view('multibyte', 'Multibyte', {
          a: 'é'.repeat(2_050),
          b: 'é'.repeat(2_050),
          c: 'é'.repeat(2_050),
          d: 'é'.repeat(2_050),
        }),
        view('null', 'Null', { setting: null, order: ['first', 'second'] }),
        view('ordinary-keys', 'Ordinary Keys', JSON.parse('{"__proto__":null,"ordinary":null}')),
      ],
    } as ProjectInventory;
    const after: ProjectInventory = {
      ...empty,
      views: [
        view('multibyte', 'Multibyte', {
          a: 'é'.repeat(2_050),
          b: 'é'.repeat(2_050),
          c: 'é'.repeat(2_050),
          d: 'é'.repeat(2_050),
        }),
        view('null', 'Null', { order: ['second', 'first'], setting: null }),
        view('ordinary-keys', 'Ordinary Keys', JSON.parse('{"ordinary":null,"__proto__":null}')),
      ],
    } as ProjectInventory;

    const result = verifyDefaultViewPreservation(before, after, []);
    expect(result.discrepancies).toEqual([
      { kind: 'settings_unverified', viewId: 'multibyte', name: 'Multibyte' },
      { kind: 'settings_changed', viewId: 'null', name: 'Null' },
    ]);
    expect(JSON.stringify(result)).not.toContain('é');
  });

  it('keeps all six proposed defaults while reporting a changed customer view without settings', () => {
    const before: ProjectInventory = {
      ...empty,
      views: [view('customer', 'Customer View', { confidentialLabel: 'private-value' })],
    };
    const proposals = planFor(before).operations;
    const after: ProjectInventory = {
      ...empty,
      views: [
        view('customer', 'Customer View', { confidentialLabel: 'changed-private-value' }),
        ...proposals
          .filter((operation) => operation.kind === 'create_view')
          .map((operation, index) => view(`default-${index}`, operation.name, { layout: 'table' })),
      ],
    };

    expect(proposals.filter((operation) => operation.kind === 'create_view')).toHaveLength(6);
    const result = verifyDefaultViewPreservation(before, after, proposals);
    expect(result).toEqual({
      status: 'discrepancies',
      discrepancies: [{ kind: 'settings_changed', viewId: 'customer', name: 'Customer View' }],
    });
    expect(JSON.stringify(result)).not.toContain('private-value');
  });

  it('marks partial or ambiguous observations incomplete and binds both reads to one Project', () => {
    const complete = { ...empty, views: [view('same', 'A', { layout: 'table' })] };
    const partial = { ...empty, complete: false };
    expect(verifyDefaultViewPreservation(complete, partial, [])).toEqual({
      status: 'incomplete',
      discrepancies: [{ kind: 'observation_incomplete' }],
    });
    const duplicate = { ...empty, views: [view('same', 'A', {}), view('same', 'B', {})] };
    expect(verifyDefaultViewPreservation(complete, duplicate, [])).toEqual({
      status: 'incomplete',
      discrepancies: [{ kind: 'inventory_invalid' }],
    });
    expect(() =>
      verifyDefaultViewPreservation(complete, { ...empty, projectId: 'other' }, []),
    ).toThrow('Project inventory binding mismatch');
  });
});
