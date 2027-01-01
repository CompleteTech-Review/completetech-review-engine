import { describe, expect, it } from 'vitest';
import {
  readPlannerProjectItemPages,
  type PlannerProjectItemPage,
  type PlannerProjectItemPageSource,
} from '../src/planner-project-item-pages.js';

const roster = [
  { repositoryId: 'repo', issueNumber: 10 },
  { repositoryId: 'repo', issueNumber: 11 },
] as const;

function page(
  nodes: PlannerProjectItemPage['nodes'],
  hasNextPage = false,
  endCursor: string | null = null,
  projectId = 'project',
  repositoryId = 'repo',
): PlannerProjectItemPage {
  return { projectId, repositoryId, nodes, hasNextPage, endCursor };
}

function sourceWith(
  readItems: PlannerProjectItemPageSource['readItems'],
): PlannerProjectItemPageSource {
  return {
    async readProject(projectId, repositoryId) {
      return { id: projectId, repositoryId };
    },
    readItems,
  };
}

describe('planner Project item pages', () => {
  it('returns complete membership and unrelated items from multiple pages', async () => {
    const calls: Array<string | null> = [];
    const source = sourceWith(async (_projectId, _repositoryId, after) => {
      calls.push(after);
      if (after === null)
        return page(
          [
            { id: 'item-10', issue: { repositoryId: 'repo', issueNumber: 10 } },
            { id: 'draft', issue: null },
          ],
          true,
          'next',
        );
      return page([{ id: 'item-11', issue: { repositoryId: 'repo', issueNumber: 11 } }]);
    });
    await expect(readPlannerProjectItemPages(source, 'project', 'repo', roster)).resolves.toEqual({
      projectId: 'project',
      repositoryId: 'repo',
      complete: true,
      planned: [
        { repositoryId: 'repo', issueNumber: 10, itemId: 'item-10' },
        { repositoryId: 'repo', issueNumber: 11, itemId: 'item-11' },
      ],
      missing: [],
      unrelated: [{ id: 'draft', issue: null }],
    });
    expect(calls).toEqual([null, 'next']);
  });

  it('marks absent planned items only after an empty complete result', async () => {
    const result = await readPlannerProjectItemPages(
      sourceWith(async () => page([])),
      'project',
      'repo',
      roster,
    );
    expect(result).toMatchObject({ complete: true, planned: [], missing: roster, unrelated: [] });
  });

  it('allows an identical repeated issue row across pages but rejects conflicting bindings', async () => {
    const same = { id: 'item-10', issue: { repositoryId: 'repo', issueNumber: 10 } } as const;
    const repeated = sourceWith(async (_p, _r, after) =>
      after === null ? page([same], true, 'next') : page([same]),
    );
    expect(
      (await readPlannerProjectItemPages(repeated, 'project', 'repo', roster)).planned,
    ).toEqual([{ repositoryId: 'repo', issueNumber: 10, itemId: 'item-10' }]);

    const conflict = sourceWith(async (_p, _r, after) =>
      after === null
        ? page([same], true, 'next')
        : page([{ id: 'item-other', issue: { repositoryId: 'repo', issueNumber: 10 } }]),
    );
    await expect(readPlannerProjectItemPages(conflict, 'project', 'repo', roster)).rejects.toThrow(
      'conflicting Project issue binding',
    );

    const idConflict = sourceWith(async () =>
      page([
        { id: 'item-10', issue: { repositoryId: 'repo', issueNumber: 10 } },
        { id: 'item-10', issue: { repositoryId: 'repo', issueNumber: 11 } },
      ]),
    );
    await expect(
      readPlannerProjectItemPages(idConflict, 'project', 'repo', roster),
    ).rejects.toThrow('conflicting Project item ID binding');
  });

  it('rejects cursor loops, Project drift, and page exhaustion', async () => {
    const loop = sourceWith(async (_p, _r, after) => page([], true, after ?? 'repeat'));
    await expect(readPlannerProjectItemPages(loop, 'project', 'repo', roster)).rejects.toThrow(
      'repeated or missing',
    );
    const drift = sourceWith(async () => page([], false, null, 'other'));
    await expect(readPlannerProjectItemPages(drift, 'project', 'repo', roster)).rejects.toThrow(
      'mismatched Project',
    );
    const endless = sourceWith(async (_p, _r, after) =>
      page([], true, `cursor-${after ?? 'first'}`),
    );
    await expect(
      readPlannerProjectItemPages(endless, 'project', 'repo', roster, { maxPages: 2 }),
    ).rejects.toThrow('page bound');
  });

  it('propagates cancellation and source failures without returning partial membership', async () => {
    const cancelled = new AbortController();
    cancelled.abort(new Error('stop'));
    await expect(
      readPlannerProjectItemPages(
        sourceWith(async () => page([])),
        'project',
        'repo',
        roster,
        { signal: cancelled.signal },
      ),
    ).rejects.toThrow('stop');
    const failure = sourceWith(async () => {
      throw new Error('offline source failed');
    });
    await expect(readPlannerProjectItemPages(failure, 'project', 'repo', roster)).rejects.toThrow(
      'offline source failed',
    );
  });

  it('snapshots mutable page buffers before the next source call', async () => {
    const row = { id: 'item-10', issue: { repositoryId: 'repo', issueNumber: 10 } };
    const source = sourceWith(async (_p, _r, after) => {
      if (after === null) return page([row], true, 'next');
      row.id = 'changed';
      row.issue.issueNumber = 11;
      return page([]);
    });
    const result = await readPlannerProjectItemPages(source, 'project', 'repo', roster);
    expect(result.planned).toEqual([{ repositoryId: 'repo', issueNumber: 10, itemId: 'item-10' }]);
  });
});
