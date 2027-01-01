import { describe, expect, it } from 'vitest';
import { assessArchUnitModuleAttemptEvidence } from '../src/archunit-module-attempt-selection.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 10, repositoryId: 20, headSha: 'a'.repeat(40) };
const rule = { classname: 'com.example.ArchitectureTest', name: 'layers' };
const expected = { module: 'billing', runId: 'run-final', attemptId: 'attempt-final' };

function evidence(body: string) {
  return normalizeJunit(
    Buffer.from(`<testsuite>${body}</testsuite>`),
    { toolName: 'archunit', toolVersion: '1.3.0', tier: 1 },
    [],
  );
}

const failed = `<testcase classname="${rule.classname}" name="${rule.name}"><failure/></testcase>`;
const passed = `<testcase classname="${rule.classname}" name="${rule.name}"/>`;
const skipped = `<testcase classname="${rule.classname}" name="${rule.name}"><skipped/></testcase>`;

function report(
  module: string,
  artifactId: string,
  runId: string,
  attemptId: string,
  body: string,
  overrides: Record<string, unknown> = {},
) {
  return { ...scope, module, artifactId, runId, attemptId, evidence: evidence(body), ...overrides };
}

function assess(reports: ReturnType<typeof report>[], overrides: Record<string, unknown> = {}) {
  return assessArchUnitModuleAttemptEvidence({
    scope,
    complete: true,
    expected,
    rule,
    reports,
    ...overrides,
  });
}

describe('ArchUnit module attempt selection', () => {
  it('ignores an earlier failure when the selected final attempt passes', () => {
    const result = assess([
      report('billing', 'artifact-old', 'run-final', 'attempt-old', failed),
      report('billing', 'artifact-final', 'run-final', 'attempt-final', passed),
    ]);
    expect(result).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      runId: 'run-final',
      attemptId: 'attempt-final',
      matchedArtifactIds: [],
    });
  });

  it('reproduces a failure only from the selected module, run, and attempt', () => {
    const result = assess([
      report('orders', 'artifact-orders', 'run-final', 'attempt-final', failed),
      report('billing', 'artifact-other-run', 'run-old', 'attempt-final', failed),
      report('billing', 'artifact-other-attempt', 'run-final', 'attempt-old', failed),
      report('billing', 'artifact-selected', 'run-final', 'attempt-final', failed),
    ]);
    expect(result).toMatchObject({
      state: 'matched',
      evidenceLevel: 'test_reproduced',
      matchedArtifactIds: ['artifact-selected'],
    });
  });

  it('permits distinct artifacts within the selected attempt', () => {
    const result = assess([
      report('billing', 'artifact-rule', 'run-final', 'attempt-final', failed),
      report(
        'billing',
        'artifact-other-tests',
        'run-final',
        'attempt-final',
        '<testcase classname="OtherTest" name="other"/>',
      ),
    ]);
    expect(result).toMatchObject({
      state: 'matched',
      matchedArtifactIds: ['artifact-rule'],
    });
  });

  it('does not match identical rule names from another module', () => {
    const result = assess([
      report('orders', 'artifact-orders', 'run-final', 'attempt-final', failed),
      report('billing', 'artifact-billing', 'run-final', 'attempt-final', passed),
    ]);
    expect(result).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      matchedArtifactIds: [],
    });
  });

  it('rejects duplicate artifacts and stale scope even on unselected reports', () => {
    expect(() =>
      assess([
        report('billing', 'same-artifact', 'run-final', 'attempt-final', failed),
        report('orders', 'same-artifact', 'run-final', 'attempt-final', passed),
      ]),
    ).toThrow(NormalizationError);
    expect(() =>
      assess([
        report('orders', 'stale-artifact', 'run-final', 'attempt-final', passed, {
          headSha: 'b'.repeat(40),
        }),
      ]),
    ).toThrow(NormalizationError);
  });

  it('keeps selected skipped outcomes unmatched and missing attempts absent', () => {
    const skippedResult = assess([
      report('billing', 'artifact-skip', 'run-final', 'attempt-final', skipped),
    ]);
    expect(skippedResult).toMatchObject({ state: 'unmatched', evidenceLevel: null });

    const missingResult = assess([
      report('billing', 'artifact-old', 'run-final', 'attempt-old', failed),
    ]);
    expect(missingResult).toMatchObject({ state: 'absent', evidenceLevel: null });
  });

  it('distinguishes incomplete evidence from a complete empty snapshot', () => {
    expect(assess([], { complete: false })).toMatchObject({
      state: 'unknown',
      evidenceLevel: null,
    });
    expect(assess([])).toMatchObject({ state: 'absent', evidenceLevel: null });
  });
});
