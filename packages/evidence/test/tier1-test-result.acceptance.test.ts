import { expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';

// Local #898 fixture. The caller supplies execution status independently of report contents.
// Replace the fixture adapter with the runner's pure result entry point when #609 lands.
type Execution = { state: 'not_run' } | { state: 'completed'; report: string };
type Counts = Pick<
  ReturnType<typeof normalizeJunit>['summary'],
  'tests' | 'passed' | 'failed' | 'error' | 'skipped'
>;
type Result = { state: 'not_run'; counts: null } | { state: 'completed'; counts: Counts };
type Adapter = (execution: Execution) => Result;

const fixtureAdapter: Adapter = (execution) => {
  if (execution.state === 'not_run') return { state: 'not_run', counts: null };
  const result = normalizeJunit(
    new TextEncoder().encode(execution.report),
    { toolName: 'synthetic-tests', toolVersion: '1', tier: 1 },
    [],
  );
  expect(result.tier).toBe(1);
  const { tests, passed, failed, error, skipped } = result.summary;
  return { state: 'completed', counts: { tests, passed, failed, error, skipped } };
};

function assertTestResultContract(adapter: Adapter) {
  const mixed = `<testsuite>
    <testcase name="first"/><testcase name="second"/>
    <testcase name="third"><failure/></testcase>
    <testcase name="fourth"><error/></testcase>
    <testcase name="fifth"><skipped/></testcase>
  </testsuite>`;
  expect(adapter({ state: 'completed', report: mixed })).toEqual({
    state: 'completed',
    counts: { tests: 5, passed: 2, failed: 1, error: 1, skipped: 1 },
  });
  expect(
    adapter({ state: 'completed', report: '<testsuite><testcase name="first"/></testsuite>' }),
  ).toEqual({
    state: 'completed',
    counts: { tests: 1, passed: 1, failed: 0, error: 0, skipped: 0 },
  });
  expect(adapter({ state: 'not_run' })).toEqual({ state: 'not_run', counts: null });
  expect(() => adapter({ state: 'completed', report: '<testsuite tests="0"/>' })).toThrow();
}

it('preserves Tier 1 test totals and represents an unrun suite without counts', () => {
  assertTestResultContract(fixtureAdapter);
});
