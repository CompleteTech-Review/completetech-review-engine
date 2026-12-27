import { describe, expect, it } from 'vitest';
import { assessRequiredChecks, type CheckInventory } from '../src/required-checks.js';

const scope = { installationId: 1, repositoryId: 2, baseBranch: 'main', headSha: 'a'.repeat(40) };
const requirement = {
  context: 'test',
  integrationId: 10,
  rulesetId: 3,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};
const rules = {
  complete: true as const,
  value: { repositoryId: 2, baseBranch: 'main', requirements: [requirement] },
};
const run = {
  id: 1,
  appId: 10,
  name: 'test',
  headSha: scope.headSha,
  status: 'completed' as const,
  conclusion: 'success',
};
const inventory = (runs: CheckInventory['runs']) => ({
  complete: true as const,
  value: { installationId: 1, repositoryId: 2, headSha: scope.headSha, runs },
});

describe('required checks', () => {
  it('preserves admitted branch references when reporting failed checks', () => {
    const baseBranch = 'feature/\u0085control';
    expect(
      assessRequiredChecks(
        { ...scope, baseBranch },
        { ...rules, value: { ...rules.value, baseBranch } },
        inventory([{ ...run, conclusion: 'failure' }]),
      ),
    ).toEqual({ status: 'blocked', checks: [{ requirement, status: 'failed' }] });
  });
  it('rejects invalid matching branch references', () => {
    for (const baseBranch of [
      'main..next',
      'HEAD',
      'feature/.hidden',
      'feature/name.lock',
      'a b',
      'x'.repeat(1025),
    ]) {
      expect(
        assessRequiredChecks(
          { ...scope, baseBranch },
          { ...rules, value: { ...rules.value, baseBranch } },
          inventory([run]),
        ),
      ).toEqual({ status: 'unknown', checks: [] });
    }
  });
  it('retains a failed requirement when unrelated reader-valid run text contains controls', () => {
    expect(
      assessRequiredChecks(
        scope,
        rules,
        inventory([
          { ...run, conclusion: 'failure' },
          { ...run, id: 2, name: 'build\tlinux', conclusion: '\t' },
        ]),
      ),
    ).toMatchObject({ status: 'blocked', checks: [{ requirement, status: 'failed' }] });
  });
  it('uses the reader bounds in code points for run names and conclusions', () => {
    const compare = (name: string, conclusion: string) =>
      assessRequiredChecks(
        scope,
        rules,
        inventory([
          { ...run, conclusion: 'failure' },
          { ...run, id: 2, name, conclusion },
        ]),
      ).status;
    expect(compare('😀'.repeat(255), '😀'.repeat(63))).toBe('blocked');
    for (const [name, conclusion] of [
      ['', 'success'],
      ['a'.repeat(256), 'success'],
      ['bad\0name', 'success'],
      ['other', ''],
      ['other', 'a'.repeat(64)],
      ['other', 'bad\0conclusion'],
    ])
      expect(compare(name!, conclusion!)).toBe('unknown');
  });
  it('matches the exact name and required app and reports missing checks as blockers', () => {
    expect(
      assessRequiredChecks(
        scope,
        rules,
        inventory([
          { ...run, appId: 11 },
          { ...run, id: 2, name: 'Test' },
        ]),
      ),
    ).toMatchObject({ status: 'blocked', checks: [{ requirement, status: 'missing' }] });
    expect(
      assessRequiredChecks(
        scope,
        rules,
        inventory([run, { ...run, id: 2, appId: 11, conclusion: 'failure' }]),
      ),
    ).toMatchObject({ status: 'ready', checks: [{ status: 'passed' }] });
  });
  it('accepts an empty complete requirement set and an unconstrained app', () => {
    expect(
      assessRequiredChecks(
        scope,
        { ...rules, value: { ...rules.value, requirements: [] } },
        inventory([]),
      ),
    ).toEqual({ status: 'ready', checks: [] });
    expect(
      assessRequiredChecks(
        scope,
        {
          ...rules,
          value: { ...rules.value, requirements: [{ ...requirement, integrationId: null }] },
        },
        inventory([{ ...run, appId: 11 }]),
      ).status,
    ).toBe('ready');
  });
  it.each([
    [{ ...run, status: 'queued' as const, conclusion: null }, 'pending', 'pending'],
    [{ ...run, conclusion: 'failure' }, 'failed', 'blocked'],
    [{ ...run, conclusion: 'cancelled' }, 'failed', 'blocked'],
    [{ ...run, conclusion: 'neutral' }, 'passed', 'ready'],
    [{ ...run, conclusion: 'skipped' }, 'passed', 'ready'],
    [{ ...run, conclusion: 'new_conclusion' }, 'unknown', 'unknown'],
  ] as const)('classifies a run', (item, checkStatus, status) => {
    expect(assessRequiredChecks(scope, rules, inventory([item]))).toMatchObject({
      status,
      checks: [{ status: checkStatus }],
    });
  });
  it('treats incompatible same-name results as unknown, including without an app constraint', () => {
    const unconstrained = {
      ...rules,
      value: { ...rules.value, requirements: [{ ...requirement, integrationId: null }] },
    };
    expect(
      assessRequiredChecks(
        scope,
        unconstrained,
        inventory([run, { ...run, id: 2, appId: 11, conclusion: 'failure' }]),
      ),
    ).toMatchObject({ status: 'unknown', checks: [{ status: 'unknown' }] });
  });
  it('does not infer absence from unavailable or incomplete sources', () => {
    expect(assessRequiredChecks(scope, { complete: false }, inventory([]))).toEqual({
      status: 'unknown',
      checks: [],
    });
    expect(assessRequiredChecks(scope, rules, { complete: false })).toEqual({
      status: 'unknown',
      checks: [],
    });
  });
  it('treats mismatched scopes, stale runs, duplicates and contradictory status as unknown', () => {
    for (const bad of [
      { ...rules, value: { ...rules.value, repositoryId: 99 } },
      { ...rules, value: { ...rules.value, baseBranch: 'other' } },
    ])
      expect(assessRequiredChecks(scope, bad, inventory([run])).status).toBe('unknown');
    for (const bad of [
      { ...inventory([run]), value: { ...inventory([run]).value, installationId: 9 } },
      { ...inventory([run]), value: { ...inventory([run]).value, repositoryId: 9 } },
      { ...inventory([run]), value: { ...inventory([run]).value, headSha: 'b'.repeat(40) } },
      inventory([{ ...run, headSha: 'b'.repeat(40) }]),
      inventory([run, run]),
      inventory([{ ...run, conclusion: null }]),
    ])
      expect(assessRequiredChecks(scope, rules, bad).status).toBe('unknown');
  });
});
