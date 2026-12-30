import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateReleaseUpgradePathTests } from '../src/release-upgrade-path-tests.js';

const scope = { installationId: 4, repositoryId: 9, headSha: 'a'.repeat(40) };
const makePath = (startingRelease: string, direction: 'upgrade' | 'rollback' = 'upgrade') => ({
  packageName: '@sample/store',
  startingRelease,
  targetRevision: scope.headSha,
  direction,
  path: `tests/migrations/${direction}-${startingRelease}.xml.rs`,
});
const report = (
  path: string,
  status: string,
  binding: ReturnType<typeof makePath>,
  reportId = `report-${binding.direction}-${binding.startingRelease}`,
) => ({
  ...scope,
  ...binding,
  reportId,
  report: normalizeJunit(
    Buffer.from(
      `<testsuite><testcase name="migrates" classname="MigrationTest" file="${path}">${status}</testcase><testcase name="unrelated" classname="OtherTest" file="tests/other.rs"><failure/></testcase></testsuite>`,
    ),
    { toolName: 'migration-compatibility-tests', toolVersion: '1', tier: 1 },
    [],
  ),
});
const finding = (binding: ReturnType<typeof makePath>) => ({
  ...binding,
  evidenceLevel: 'model_inferred' as const,
  test: { name: 'migrates', classname: 'MigrationTest', path: binding.path },
});
const evaluate = (
  paths: ReturnType<typeof makePath>[],
  reports: ReturnType<typeof report>[],
  findings: ReturnType<typeof finding>[],
  complete = true,
) => evaluateReleaseUpgradePathTests({ scope, complete, paths, reports, findings });

describe('release upgrade path tests', () => {
  it('distinguishes reused JUnit identities by bound starting release', () => {
    const old = makePath('1.0.0');
    const recent = makePath('2.0.0');
    const result = evaluate(
      [old, recent],
      [report(old.path, '<failure/>', old), report(recent.path, '', recent)],
      [finding(old), finding(recent)],
    );
    expect(result.findings.map((item) => item.evidenceLevel)).toEqual([
      'test_reproduced',
      'model_inferred',
    ]);
    expect(result.findings[0]?.matches).toEqual([{ reportIndex: 0, testIndex: 0 }]);
    expect(result.findings[1]?.matches).toEqual([]);
  });

  it('promotes a rollback-only failure and leaves unrelated test cases out of the match', () => {
    const rollback = makePath('2.0.0', 'rollback');
    const result = evaluate(
      [rollback],
      [report(rollback.path, '<failure/>', rollback)],
      [finding(rollback)],
    );
    expect(result.findings[0]).toEqual({
      evidenceLevel: 'test_reproduced',
      matches: [{ reportIndex: 0, testIndex: 0 }],
    });
  });

  it('does not promote skipped cases', () => {
    const path = makePath('1.0.0');
    const result = evaluate([path], [report(path.path, '<skipped/>', path)], [finding(path)]);
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.findings[0]?.matches).toEqual([]);
  });

  it('rejects conflicting report identities and mismatched path bindings', () => {
    const path = makePath('1.0.0');
    const first = report(path.path, '<failure/>', path, 'same-id');
    const conflicting = report(path.path, '', path, 'same-id');
    expect(() => evaluate([path], [first, conflicting], [finding(path)])).toThrow('invalid_input');
    expect(() =>
      evaluate([path], [{ ...first, path: 'tests/different.rs' }], [finding(path)]),
    ).toThrow('invalid_provenance');
  });

  it('does not promote when distinct reports conflict on the same path and test identity', () => {
    const path = makePath('1.0.0');
    const result = evaluate(
      [path],
      [
        report(path.path, '<failure/>', path, 'report-a'),
        report(path.path, '<failure/>', path, 'report-b'),
      ],
      [finding(path)],
    );
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.findings[0]?.matches).toEqual([]);
  });

  it('keeps incomplete inventories inconclusive and does not infer absent paths', () => {
    const path = makePath('1.0.0');
    const incomplete = evaluate(
      [path],
      [report(path.path, '<failure/>', path)],
      [finding(path)],
      false,
    );
    expect(incomplete.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(incomplete.card).toContain('availability is unknown');
    const absent = makePath('2.0.0');
    const result = evaluate([path], [], [finding(absent)], false);
    expect(result.findings[0]?.matches).toEqual([]);
  });

  it('rejects stale target revisions and wrong repository reports', () => {
    const path = makePath('1.0.0');
    expect(() =>
      evaluate(
        [path],
        [{ ...report(path.path, '<failure/>', path), headSha: 'b'.repeat(40) }],
        [finding(path)],
      ),
    ).toThrow('invalid_provenance');
    expect(() =>
      evaluate(
        [path],
        [{ ...report(path.path, '<failure/>', path), repositoryId: 10 }],
        [finding(path)],
      ),
    ).toThrow('invalid_provenance');
    expect(() =>
      evaluate([{ ...path, targetRevision: 'b'.repeat(40) }], [], [finding(path)]),
    ).toThrow('invalid_input');
  });

  it('shows the no-evidence message on both card and summary', () => {
    const path = makePath('1.0.0');
    const result = evaluate([path], [], [finding(path)]);
    expect(result.card).toBe('No ReleaseGuard CI evidence available.');
    expect(result.summary).toBe(result.card);
  });
});
