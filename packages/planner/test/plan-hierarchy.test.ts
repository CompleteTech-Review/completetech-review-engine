import { describe, expect, it } from 'vitest';
import { buildPlanHierarchy, type HierarchyInput } from '../src/plan-hierarchy.js';

const input: HierarchyInput = {
  scopeIssue: { id: 'scope', title: 'Scope' },
  releases: [
    { id: 'r2', title: 'Second' },
    { id: 'r1', title: 'First' },
  ],
  candidates: [
    { id: 't2', title: 'Unreleased', level: 'task', parent: 'f1' },
    { id: 'f1', title: 'Feature', level: 'feature', parent: 'e1', release: 'r2' },
    { id: 'e1', title: 'Epic', level: 'epic', parent: 'scope', release: 'r1' },
    { id: 't1', title: 'Task', level: 'task', parent: 'f1', release: 'r1' },
    { id: 'e2', title: 'Other', level: 'epic', parent: 'scope' },
  ],
};

describe('offline plan hierarchy', () => {
  it('uses the scope issue as program and emits stable parent-first nodes and decided milestones', () => {
    const before = JSON.stringify(input);
    const result = buildPlanHierarchy(input);
    expect(result).toEqual({
      milestones: [
        { key: 'milestone:r1', title: 'First' },
        { key: 'milestone:r2', title: 'Second' },
      ],
      issues: [
        { key: 'issue:scope', title: 'Scope', level: 'program' },
        {
          key: 'issue:e1',
          title: 'Epic',
          level: 'epic',
          parent: 'issue:scope',
          milestone: 'milestone:r1',
        },
        {
          key: 'issue:f1',
          title: 'Feature',
          level: 'feature',
          parent: 'issue:e1',
          milestone: 'milestone:r2',
        },
        {
          key: 'issue:t1',
          title: 'Task',
          level: 'task',
          parent: 'issue:f1',
          milestone: 'milestone:r1',
        },
        { key: 'issue:t2', title: 'Unreleased', level: 'task', parent: 'issue:f1' },
        { key: 'issue:e2', title: 'Other', level: 'epic', parent: 'issue:scope' },
      ],
    });
    expect(
      buildPlanHierarchy({
        ...input,
        releases: [...input.releases].reverse(),
        candidates: [...input.candidates].reverse(),
      }),
    ).toEqual(result);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('accepts an empty plan and releases without assigned work', () => {
    expect(
      buildPlanHierarchy({
        scopeIssue: input.scopeIssue,
        candidates: [],
        releases: [{ id: 'r', title: 'Release' }],
      }),
    ).toEqual({
      milestones: [{ key: 'milestone:r', title: 'Release' }],
      issues: [{ key: 'issue:scope', title: 'Scope', level: 'program' }],
    });
  });

  it('rejects duplicate or blank identities and titles', () => {
    for (const bad of [
      { ...input, candidates: [...input.candidates, input.candidates[0]!] },
      {
        ...input,
        candidates: [
          ...input.candidates,
          { id: 'scope', title: 'Duplicate', level: 'epic' as const, parent: 'scope' },
        ],
      },
      { ...input, releases: [...input.releases, input.releases[0]!] },
      { ...input, scopeIssue: { id: ' ', title: 'Scope' } },
      { ...input, releases: [{ id: ' r', title: 'Release' }] },
      { ...input, scopeIssue: { id: 'scope', title: ' ' } },
    ])
      expect(() => buildPlanHierarchy(bad)).toThrow();
  });

  it('rejects unknown releases, orphan parents, wrong levels, and cycles before returning', () => {
    for (const candidate of [
      { id: 'bad', title: 'Bad', level: 'task' as const, parent: 'missing' },
      { id: 'bad', title: 'Bad', level: 'task' as const, parent: 'scope' },
      { id: 'bad', title: 'Bad', level: 'epic' as const, parent: 'e1' },
      { id: 'bad', title: 'Bad', level: 'epic' as const, parent: 'scope', release: 'unknown' },
      { id: 'bad', title: 'Bad', level: 'task' as const, parent: 'bad' },
    ])
      expect(() =>
        buildPlanHierarchy({ ...input, candidates: [...input.candidates, candidate] }),
      ).toThrow();
    expect(() =>
      buildPlanHierarchy({
        ...input,
        candidates: [
          { id: 'a', title: 'A', level: 'feature', parent: 'b' },
          { id: 'b', title: 'B', level: 'epic', parent: 'a' },
        ],
      }),
    ).toThrow();
  });
});
