import { describe, expect, it } from 'vitest';
import { verifyDefaultViewPreservation } from '../src/default-view-preservation.js';
import {
  readProjectInventory,
  type ProjectInventorySource,
} from '../src/project-inventory-reader.js';

function sourceWithViews(readViews: ProjectInventorySource['readViews']): ProjectInventorySource {
  return {
    async readProject(projectId) {
      return { id: projectId };
    },
    async readFields(projectId) {
      return { projectId, nodes: [], hasNextPage: false, endCursor: null };
    },
    async readOptions(projectId, fieldId) {
      return { projectId, fieldId, nodes: [], hasNextPage: false, endCursor: null };
    },
    readViews,
  };
}

describe('Project view readback snapshots', () => {
  it('keeps receipt settings independent across pages and later inventory reads', async () => {
    const reused = { filters: { state: 'open', owner: 'team-a' } };
    const source = sourceWithViews(async (projectId, after) => {
      if (after) {
        reused.filters.state = 'closed';
        return {
          projectId,
          nodes: [{ id: 'new', name: 'Hierarchy', settings: { layout: 'board' } }],
          hasNextPage: false,
          endCursor: null,
        };
      }
      return {
        projectId,
        nodes: [{ id: 'custom', name: 'Customer Board', settings: reused }],
        hasNextPage: true,
        endCursor: 'next',
      };
    });

    const before = await readProjectInventory(source, 'project');
    const after = await readProjectInventory(source, 'project');
    const result = verifyDefaultViewPreservation(before, after, [
      { kind: 'create_view', name: 'Hierarchy' },
    ]);

    expect(before.views[0]?.settings).toEqual({ filters: { state: 'open', owner: 'team-a' } });
    expect(result).toEqual({
      status: 'discrepancies',
      discrepancies: [{ kind: 'settings_changed', viewId: 'custom', name: 'Customer Board' }],
    });
  });

  it('accepts reordered object keys and a new default beside customized existing views', async () => {
    const before = await readProjectInventory(
      sourceWithViews(async (projectId) => ({
        projectId,
        nodes: [
          {
            id: 'custom',
            name: 'Customer Board',
            settings: { filters: { state: 'open', owner: 'team-a' } },
          },
        ],
        hasNextPage: false,
        endCursor: null,
      })),
      'project',
    );
    const after = await readProjectInventory(
      sourceWithViews(async (projectId) => ({
        projectId,
        nodes: [
          {
            id: 'custom',
            name: 'Customer Board',
            settings: { filters: { owner: 'team-a', state: 'open' } },
          },
          { id: 'hierarchy', name: 'Hierarchy', settings: { layout: 'board' } },
        ],
        hasNextPage: false,
        endCursor: null,
      })),
      'project',
    );

    expect(
      verifyDefaultViewPreservation(before, after, [{ kind: 'create_view', name: 'Hierarchy' }]),
    ).toEqual({
      status: 'verified',
      discrepancies: [],
    });
  });

  it('detects nested filter and array order changes without exposing settings', async () => {
    const read = async (settings: unknown) =>
      readProjectInventory(
        sourceWithViews(async (projectId) => ({
          projectId,
          nodes: [{ id: 'custom', name: 'Customer Board', settings }],
          hasNextPage: false,
          endCursor: null,
        })),
        'project',
      );
    const before = await read({
      filters: { states: ['open', 'blocked'], query: 'private-before' },
    });
    const after = await read({ filters: { states: ['blocked', 'open'], query: 'private-after' } });
    const result = verifyDefaultViewPreservation(before, after, []);

    expect(result.discrepancies).toEqual([
      { kind: 'settings_changed', viewId: 'custom', name: 'Customer Board' },
    ]);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('leaves missing or unsupported settings unverified and honors cancellation', async () => {
    const mutable = { filters: { state: 'open' } };
    const first = await readProjectInventory(
      sourceWithViews(async (projectId) => ({
        projectId,
        nodes: [
          { id: 'missing', name: 'Missing', settings: undefined },
          { id: 'unsupported', name: 'Unsupported', settings: mutable },
        ],
        hasNextPage: false,
        endCursor: null,
      })),
      'project',
    );
    mutable.filters.state = 'closed';
    const second = await readProjectInventory(
      sourceWithViews(async (projectId) => ({
        projectId,
        nodes: [
          { id: 'missing', name: 'Missing', settings: undefined },
          { id: 'unsupported', name: 'Unsupported', settings: new Date() },
        ],
        hasNextPage: false,
        endCursor: null,
      })),
      'project',
    );
    expect(verifyDefaultViewPreservation(first, second, []).discrepancies).toEqual([
      { kind: 'settings_unverified', viewId: 'missing', name: 'Missing' },
      { kind: 'settings_unverified', viewId: 'unsupported', name: 'Unsupported' },
    ]);

    const controller = new AbortController();
    const cancelling = sourceWithViews(async (projectId) => {
      controller.abort(new Error('cancelled during view read'));
      return { projectId, nodes: [], hasNextPage: false, endCursor: null };
    });
    await expect(
      readProjectInventory(cancelling, 'project', { signal: controller.signal }),
    ).rejects.toThrow('cancelled during view read');
  });
});
