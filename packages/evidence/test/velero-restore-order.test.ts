import { describe, expect, it } from 'vitest';
import { reviewVeleroRestoreOrder } from '../src/velero-restore-order.js';

const r = (group: string, resource: string, name: string, namespace?: string) => ({
  group,
  resource,
  ...(namespace === undefined ? {} : { namespace }),
  name,
});
const entry = (resource: ReturnType<typeof r>, revision = 'rev-1') => ({ revision, resource });
const dependency = (
  dependent: ReturnType<typeof r>,
  prerequisite: ReturnType<typeof r>,
  revision = 'rev-1',
) => ({ revision, dependent, prerequisite });
const review = (
  priority: ReturnType<typeof entry>[],
  prerequisites: ReturnType<typeof dependency>[],
) => reviewVeleroRestoreOrder({ cluster: 'cluster-a', revision: 'rev-1', priority, prerequisites });

describe('reviewVeleroRestoreOrder', () => {
  it('finds a custom resource ordered before its definition prerequisite', () => {
    const definition = r(
      'apiextensions.k8s.io',
      'customresourcedefinitions',
      'widgets.example.test',
    );
    const custom = r('example.test', 'widgets', 'sample', 'team-a');
    expect(
      review([entry(custom), entry(definition)], [dependency(custom, definition)]).observations,
    ).toMatchObject([{ status: 'dependent-before-prerequisite' }]);
  });

  it('uses relative positions when unrelated resources occur between a valid pair', () => {
    const prereq = r('apps', 'deployments', 'db', 'team-a');
    const middle = r('v1', 'configmaps', 'settings', 'team-a');
    const dependent = r('apps', 'deployments', 'api', 'team-a');
    expect(
      review([entry(prereq), entry(middle), entry(dependent)], [dependency(dependent, prereq)])
        .observations[0]?.status,
    ).toBe('prerequisite-before-dependent');
  });

  it('keeps same short names in different API groups distinct', () => {
    const a = r('group-a.test', 'things', 'same', 'team-a');
    const b = r('group-b.test', 'things', 'same', 'team-a');
    const dependent = r('group-c.test', 'things', 'child', 'team-a');
    const result = review(
      [entry(b), entry(dependent), entry(a)],
      [dependency(dependent, a), dependency(dependent, b)],
    );
    expect(
      Object.fromEntries(result.observations.map((o) => [o.prerequisite.group, o.status])),
    ).toEqual({
      'group-a.test': 'dependent-before-prerequisite',
      'group-b.test': 'prerequisite-before-dependent',
    });
  });

  it('leaves omitted effective priority unknown when prerequisite extraction is incomplete', () => {
    const dependent = r('apps', 'deployments', 'api', 'team-a');
    const missing = r('v1', 'secrets', 'credentials', 'team-a');
    expect(
      review([entry(dependent)], [dependency(dependent, missing)]).observations[0],
    ).toMatchObject({ status: 'priority-unknown', reason: 'prerequisite-not-listed' });
  });

  it('marks repeated priority entries conflicting and ignores unrelated duplicate identities', () => {
    const dependent = r('apps', 'deployments', 'api', 'team-a');
    const prerequisite = r('v1', 'configmaps', 'settings', 'team-a');
    expect(
      review(
        [entry(dependent), entry(prerequisite), entry(dependent)],
        [dependency(dependent, prerequisite)],
      ).observations[0],
    ).toMatchObject({ status: 'conflict', reason: 'duplicate-priority-entry' });
  });

  it('keeps mixed-revision declarations unknown', () => {
    const dependent = r('apps', 'deployments', 'api', 'team-a');
    const prerequisite = r('v1', 'configmaps', 'settings', 'team-a');
    expect(
      review(
        [entry(prerequisite), entry(dependent)],
        [dependency(dependent, prerequisite, 'rev-2')],
      ).observations[0],
    ).toMatchObject({ status: 'priority-unknown', reason: 'revision-mismatch' });
  });

  it('detects dependency cycles without asserting readiness', () => {
    const a = r('apps', 'deployments', 'a', 'team-a');
    const b = r('apps', 'deployments', 'b', 'team-a');
    expect(
      review([entry(a), entry(b)], [dependency(a, b), dependency(b, a)]).observations.map(
        (o) => o.status,
      ),
    ).toEqual(['cycle', 'cycle']);
  });

  it('does not label a separate acyclic relationship as part of a cycle', () => {
    const a = r('apps', 'deployments', 'a', 'team-a');
    const b = r('apps', 'deployments', 'b', 'team-a');
    const c = r('apps', 'deployments', 'c', 'team-a');
    const d = r('apps', 'deployments', 'd', 'team-a');
    const result = review(
      [entry(a), entry(b), entry(c), entry(d)],
      [dependency(a, b), dependency(b, a), dependency(c, d)],
    );
    expect(result.observations.map((o) => o.status).sort()).toEqual([
      'cycle',
      'cycle',
      'dependent-before-prerequisite',
    ]);
  });

  it('marks contradictory revisions for one relationship as a conflict', () => {
    const a = r('apps', 'deployments', 'a', 'team-a');
    const b = r('v1', 'configmaps', 'b', 'team-a');
    expect(
      review([entry(b), entry(a)], [dependency(a, b), dependency(a, b, 'rev-2')]).observations[0],
    ).toMatchObject({ status: 'conflict', reason: 'conflicting-declarations' });
  });

  it('bounds and validates normalized input', () => {
    const a = r('apps', 'deployments', 'a', 'team-a');
    const sparsePriority = new Array(2);
    sparsePriority[1] = entry(a);
    expect(() =>
      reviewVeleroRestoreOrder({
        cluster: 'cluster-a',
        revision: 'rev-1',
        priority: Array(1001).fill(entry(a)),
        prerequisites: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      reviewVeleroRestoreOrder({
        cluster: 'cluster-a',
        revision: 'rev-1',
        priority: sparsePriority,
        prerequisites: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
