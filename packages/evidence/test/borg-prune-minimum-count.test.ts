import { describe, expect, it } from 'vitest';
import {
  reviewBorgPruneMinimumCount,
  type BorgPruneMinimumCountInput,
} from '../src/borg-prune-minimum-count.js';

const requirement = { repository: 'repo-a', archiveSelector: 'host=app', minimumCount: 3 };
const policy = (repository: string, archiveSelector: string, keepLast: 'unlimited' | number) => ({
  repository,
  archiveSelector,
  keepLast:
    keepLast === 'unlimited'
      ? ({ kind: 'unlimited' } as const)
      : ({ kind: 'count', value: keepLast } as const),
});
const run = (input: Partial<BorgPruneMinimumCountInput> = {}) =>
  reviewBorgPruneMinimumCount({
    inventoryComplete: true,
    requirements: [requirement],
    previousPolicies: [policy('repo-a', 'host=app', 5)],
    proposedPolicies: [policy('repo-a', 'host=app', 3)],
    ...input,
  });

describe('reviewBorgPruneMinimumCount', () => {
  it('accepts the exact minimum and reports no reduction finding', () => {
    const report = run();
    expect(report.assessments[0]).toMatchObject({
      status: 'unchanged',
      previousCount: 5,
      proposedCount: 3,
    });
    expect(report.findings).toEqual([]);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('identifies a newly insufficient explicit keep-last count', () => {
    const report = run({ proposedPolicies: [policy('repo-a', 'host=app', 2)] });
    expect(report.assessments[0]).toMatchObject({
      status: 'reduced-below-minimum',
      minimumCount: 3,
      previousCount: 5,
      proposedCount: 2,
    });
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(report.findings[0]?.summary).not.toMatch(/delete|archive contents/i);
  });

  it('treats explicit unlimited retention as a known count above the minimum', () => {
    const report = run({
      previousPolicies: [policy('repo-a', 'host=app', 'unlimited')],
      proposedPolicies: [policy('repo-a', 'host=app', 'unlimited')],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'unchanged',
      previousRetention: 'unlimited',
      proposedRetention: 'unlimited',
    });
  });

  it('matches repository and selector independently', () => {
    const report = run({
      previousPolicies: [policy('repo-b', 'host=app', 1), policy('repo-a', 'host=app', 5)],
      proposedPolicies: [policy('repo-b', 'host=app', 0), policy('repo-a', 'host=app', 3)],
    });
    expect(report.assessments[0]?.status).toBe('unchanged');
  });

  it('marks an altered selector incomplete for the requested archive set', () => {
    const report = run({ proposedPolicies: [policy('repo-a', 'host=other', 2)] });
    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['missing-proposed-policy'],
    });
  });

  it('skips ambiguous policy combinations and incomplete inventories', () => {
    const ambiguous = run({
      proposedPolicies: [policy('repo-a', 'host=app', 2), policy('repo-a', 'host=app', 4)],
    });
    expect(ambiguous.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['ambiguous-proposed-policy'],
    });
    const incomplete = run({ inventoryComplete: false });
    expect(incomplete.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['incomplete-inventory'],
    });
  });

  it('is deterministic and does not claim to predict archive deletion', () => {
    const input = {
      inventoryComplete: true,
      requirements: [requirement],
      previousPolicies: [policy('repo-a', 'host=app', 3)],
      proposedPolicies: [policy('repo-a', 'host=app', 3)],
    };
    expect(run(input)).toEqual(run(input));
    expect(JSON.stringify(run(input))).not.toMatch(/predicted deletion/i);
  });
});
