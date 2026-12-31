import { describe, expect, it } from 'vitest';
import { preparePlanHierarchy } from '../src/planner-issue-type-binding.js';
import type { HierarchyInput } from '../src/plan-hierarchy.js';
import type { RepositoryInventorySnapshot } from '../src/repository-inventory-reader.js';

const hierarchy: HierarchyInput = {
  scopeIssue: { id: 'scope', title: 'Scope' },
  releases: [],
  candidates: [
    { id: 'task-b', title: 'Task B', level: 'task', parent: 'feature' },
    { id: 'feature', title: 'Feature', level: 'feature', parent: 'epic' },
    { id: 'epic', title: 'Epic', level: 'epic', parent: 'scope' },
    { id: 'task-a', title: 'Task A', level: 'task', parent: 'feature' },
  ],
};

function inventory(
  repository = 'owner/repo',
  issueTypes: readonly { id: string; name: string }[] = [
    { id: 'type-task-v1', name: 'Task' },
    { id: 'type-feature', name: 'Feature' },
    { id: 'type-epic', name: 'Epic' },
  ],
): RepositoryInventorySnapshot {
  return { repository, complete: true, objects: [], issueTypes };
}

const mapping = { epic: 'Epic', feature: 'Feature', task: 'Task' } as const;
const typeId = (issue: { issueType?: { status: string; id?: string } }): string | undefined =>
  issue.issueType?.status === 'resolved' ? issue.issueType.id : undefined;

describe('planner issue type binding', () => {
  it('binds exact observed names for the intended repository and is stable across shuffled input', () => {
    const result = preparePlanHierarchy({
      repository: 'owner/repo',
      inventory: inventory(),
      hierarchy,
      levelTypeNames: mapping,
    });
    const shuffled = preparePlanHierarchy({
      repository: 'owner/repo',
      inventory: inventory('owner/repo', [
        { id: 'type-epic', name: 'Epic' },
        { id: 'type-task-v1', name: 'Task' },
        { id: 'type-feature', name: 'Feature' },
      ]),
      hierarchy: { ...hierarchy, candidates: [...hierarchy.candidates].reverse() },
      levelTypeNames: mapping,
    });
    expect(shuffled).toEqual(result);
    expect(result.issues[0]).toEqual({ key: 'issue:scope', title: 'Scope', level: 'program' });
    expect(result.issues.filter((issue) => issue.level === 'task').map(typeId)).toEqual([
      'type-task-v1',
      'type-task-v1',
    ]);
  });

  it('keeps names repository-scoped and rejects a repository mismatch', () => {
    const otherRepo = inventory('elsewhere/repo');
    expect(() =>
      preparePlanHierarchy({
        repository: 'owner/repo',
        inventory: otherRepo,
        hierarchy,
        levelTypeNames: mapping,
      }),
    ).toThrow(/repository/);
    const result = preparePlanHierarchy({
      repository: 'elsewhere/repo',
      inventory: otherRepo,
      hierarchy,
      levelTypeNames: { epic: 'Task', feature: 'Feature', task: 'Epic' },
    });
    expect(typeId(result.issues.find((issue) => issue.key === 'issue:epic')!)).toBe('type-task-v1');
  });

  it('leaves missing and duplicate-name types unresolved', () => {
    const result = preparePlanHierarchy({
      repository: 'owner/repo',
      inventory: inventory('owner/repo', [
        { id: 'a', name: 'Epic' },
        { id: 'b', name: 'Epic' },
        { id: 'c', name: 'Feature' },
      ]),
      hierarchy,
      levelTypeNames: mapping,
    });
    expect(result.issues.find((issue) => issue.key === 'issue:epic')?.issueType).toEqual({
      status: 'unresolved',
      reason: 'ambiguous-name',
      name: 'Epic',
    });
    expect(result.issues.find((issue) => issue.key === 'issue:task-a')?.issueType).toEqual({
      status: 'unresolved',
      reason: 'missing-name',
      name: 'Task',
    });
  });

  it('does not cache type IDs across observations and marks duplicate mappings unresolved', () => {
    const first = preparePlanHierarchy({
      repository: 'owner/repo',
      inventory: inventory(),
      hierarchy,
      levelTypeNames: mapping,
    });
    const second = preparePlanHierarchy({
      repository: 'owner/repo',
      inventory: inventory('owner/repo', [
        { id: 'type-task-v2', name: 'Task' },
        { id: 'type-feature', name: 'Feature' },
        { id: 'type-epic', name: 'Epic' },
      ]),
      hierarchy,
      levelTypeNames: mapping,
    });
    expect(typeId(first.issues.find((issue) => issue.key === 'issue:task-a')!)).toBe(
      'type-task-v1',
    );
    expect(typeId(second.issues.find((issue) => issue.key === 'issue:task-a')!)).toBe(
      'type-task-v2',
    );
    const duplicate = preparePlanHierarchy({
      repository: 'owner/repo',
      inventory: inventory(),
      hierarchy,
      levelTypeNames: { epic: 'Shared', feature: 'Shared', task: 'Task' },
    });
    expect(
      duplicate.issues
        .filter((issue) => issue.level === 'epic' || issue.level === 'feature')
        .every(
          (issue) =>
            issue.issueType?.status === 'unresolved' &&
            issue.issueType.reason === 'duplicate-mapping',
        ),
    ).toBe(true);
  });
});
