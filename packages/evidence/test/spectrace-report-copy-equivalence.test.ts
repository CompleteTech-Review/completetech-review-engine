import { describe, expect, it } from 'vitest';
import { normalizeJunit, type NormalizedJunit, type NormalizedTestCase } from '../src/junit.js';
import { evaluateSpecTraceCiWithArtifacts } from '../src/spectrace-artifact-links.js';

const scope = {
  tenantId: 'tenant-a',
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};
const provenance = { toolName: 'fixture-runner', toolVersion: '1.0', tier: 1 as const };
const linkedFinding = {
  invariantId: 'invoice-total',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const unlinkedFinding = {
  invariantId: 'tax-rounding',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};

function makeReport(
  xml: string,
  overrideProvenance: { toolName: string; toolVersion: string; tier: 0 | 1 | 2 } = provenance,
): NormalizedJunit {
  return normalizeJunit(Buffer.from(xml), overrideProvenance, []);
}

function reorderObject<T extends object>(value: T): T {
  const entries = Object.entries(value).reverse();
  return Object.fromEntries(entries) as T;
}

function reorderReport(report: NormalizedJunit): NormalizedJunit {
  const roundTripped = JSON.parse(JSON.stringify(report)) as NormalizedJunit;
  const reorderedTestCases = roundTripped.testCases.map((testCase) =>
    reorderObject<NormalizedTestCase>({ ...testCase }),
  );
  const reordered: NormalizedJunit = reorderObject({
    ...roundTripped,
    tool: reorderObject({ ...roundTripped.tool }),
    summary: reorderObject({ ...roundTripped.summary }),
    testCases: reorderedTestCases,
  });
  return JSON.parse(JSON.stringify(reordered)) as NormalizedJunit;
}

describe('SpecTrace report copy equivalence', () => {
  it('accepts round-tripped report copies with reordered keys and raises only the linked invariant', () => {
    const xml =
      '<testsuite tests="2" failures="1">' +
      '<testcase name="same name" classname="suite.A"/>' +
      '<testcase name="same name" classname="suite.B"><failure message="boom"/></testcase>' +
      '</testsuite>';
    const original = makeReport(xml);
    const reordered = reorderReport(original);

    expect(JSON.stringify(original)).not.toBe(JSON.stringify(reordered));

    const result = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings: [linkedFinding, unlinkedFinding],
      inventory: [{ artifactId: 'artifact-a', scope }],
      reportCopies: [
        { artifactId: 'artifact-a', report: original },
        { artifactId: 'artifact-a', report: reordered },
      ],
      links: [{ artifactId: 'artifact-a', testIndex: 1, invariantId: linkedFinding.invariantId }],
      complete: true,
    });

    expect(result.findings).toEqual([
      { ...linkedFinding, evidenceLevel: 'test_reproduced' },
      unlinkedFinding,
    ]);
    expect(result.card).toBe('CI evidence available.');
    expect(result.summary).toBe('CI evidence available.');
  });

  it('rejects a stale inventory entry without a copy alongside a valid linked failure', () => {
    const xml =
      '<testsuite tests="1" failures="1"><testcase name="check"><failure/></testcase></testsuite>';
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings: [linkedFinding],
        inventory: [
          { artifactId: 'valid-artifact', scope },
          { artifactId: 'stale-no-copy', scope: { ...scope, headSha: 'b'.repeat(40) } },
        ],
        reportCopies: [{ artifactId: 'valid-artifact', report: makeReport(xml) }],
        links: [
          { artifactId: 'valid-artifact', testIndex: 0, invariantId: linkedFinding.invariantId },
        ],
        complete: true,
      }),
    ).toThrow('SpecTrace CI scope mismatch');
  });

  it('rejects mismatched tenant, installation, and repository inventory entries without copies', () => {
    const xml =
      '<testsuite tests="1" failures="1"><testcase name="check"><failure/></testcase></testsuite>';
    const mismatchedScopes = [
      { ...scope, tenantId: 'tenant-b' },
      { ...scope, installationId: 999 },
      { ...scope, repositoryId: 888 },
    ];
    for (const mismatchedScope of mismatchedScopes) {
      expect(() =>
        evaluateSpecTraceCiWithArtifacts({
          scope,
          findings: [linkedFinding],
          inventory: [
            { artifactId: 'valid-artifact', scope },
            { artifactId: 'mismatched-no-copy', scope: mismatchedScope },
          ],
          reportCopies: [{ artifactId: 'valid-artifact', report: makeReport(xml) }],
          links: [
            {
              artifactId: 'valid-artifact',
              testIndex: 0,
              invariantId: linkedFinding.invariantId,
            },
          ],
          complete: true,
        }),
      ).toThrow('SpecTrace CI scope mismatch');
    }
  });

  it('rejects copies with changed outcome', () => {
    const failing = makeReport(
      '<testsuite tests="1" failures="1"><testcase name="check"><failure/></testcase></testsuite>',
    );
    const passing = makeReport(
      '<testsuite tests="1" failures="0"><testcase name="check"/></testsuite>',
    );
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings: [linkedFinding],
        inventory: [{ artifactId: 'artifact-a', scope }],
        reportCopies: [
          { artifactId: 'artifact-a', report: failing },
          { artifactId: 'artifact-a', report: reorderReport(passing) },
        ],
        links: [{ artifactId: 'artifact-a', testIndex: 0, invariantId: linkedFinding.invariantId }],
        complete: true,
      }),
    ).toThrow('Conflicting SpecTrace artifact report copies');
  });

  it('rejects copies with changed classname', () => {
    const first = makeReport(
      '<testsuite tests="1" failures="1"><testcase name="check" classname="suite.A"><failure/></testcase></testsuite>',
    );
    const second = makeReport(
      '<testsuite tests="1" failures="1"><testcase name="check" classname="suite.B"><failure/></testcase></testsuite>',
    );
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings: [linkedFinding],
        inventory: [{ artifactId: 'artifact-a', scope }],
        reportCopies: [
          { artifactId: 'artifact-a', report: first },
          { artifactId: 'artifact-a', report: reorderReport(second) },
        ],
        links: [{ artifactId: 'artifact-a', testIndex: 0, invariantId: linkedFinding.invariantId }],
        complete: true,
      }),
    ).toThrow('Conflicting SpecTrace artifact report copies');
  });

  it('rejects copies with changed summary count', () => {
    const first = makeReport(
      '<testsuite tests="1" failures="1"><testcase name="check"><failure/></testcase></testsuite>',
    );
    const alteredSummary: NormalizedJunit = {
      ...reorderReport(first),
      summary: { ...first.summary, failingOnChangedLines: 1 },
    };
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings: [linkedFinding],
        inventory: [{ artifactId: 'artifact-a', scope }],
        reportCopies: [
          { artifactId: 'artifact-a', report: first },
          { artifactId: 'artifact-a', report: alteredSummary },
        ],
        links: [{ artifactId: 'artifact-a', testIndex: 0, invariantId: linkedFinding.invariantId }],
        complete: true,
      }),
    ).toThrow('Conflicting SpecTrace artifact report copies');
  });

  it('rejects copies with changed provenance', () => {
    const xml =
      '<testsuite tests="1" failures="1"><testcase name="check"><failure/></testcase></testsuite>';
    const first = makeReport(xml, { toolName: 'fixture-runner', toolVersion: '1.0', tier: 1 });
    const changedTool = makeReport(xml, { toolName: 'other-runner', toolVersion: '1.0', tier: 1 });
    const changedVersion = makeReport(xml, {
      toolName: 'fixture-runner',
      toolVersion: '2.0',
      tier: 1,
    });
    const changedTier = makeReport(xml, {
      toolName: 'fixture-runner',
      toolVersion: '1.0',
      tier: 2,
    });

    for (const conflict of [changedTool, changedVersion, changedTier]) {
      expect(() =>
        evaluateSpecTraceCiWithArtifacts({
          scope,
          findings: [linkedFinding],
          inventory: [{ artifactId: 'artifact-a', scope }],
          reportCopies: [
            { artifactId: 'artifact-a', report: first },
            { artifactId: 'artifact-a', report: reorderReport(conflict) },
          ],
          links: [
            { artifactId: 'artifact-a', testIndex: 0, invariantId: linkedFinding.invariantId },
          ],
          complete: true,
        }),
      ).toThrow('Conflicting SpecTrace artifact report copies');
    }
  });

  it('rejects copies with swapped equal-name tests', () => {
    const first = makeReport(
      '<testsuite tests="2" failures="1">' +
        '<testcase name="same name" classname="suite.A"/>' +
        '<testcase name="same name" classname="suite.B"><failure/></testcase>' +
        '</testsuite>',
    );
    const swapped = makeReport(
      '<testsuite tests="2" failures="1">' +
        '<testcase name="same name" classname="suite.B"><failure/></testcase>' +
        '<testcase name="same name" classname="suite.A"/>' +
        '</testsuite>',
    );
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings: [linkedFinding],
        inventory: [{ artifactId: 'artifact-a', scope }],
        reportCopies: [
          { artifactId: 'artifact-a', report: first },
          { artifactId: 'artifact-a', report: reorderReport(swapped) },
        ],
        links: [{ artifactId: 'artifact-a', testIndex: 1, invariantId: linkedFinding.invariantId }],
        complete: true,
      }),
    ).toThrow('Conflicting SpecTrace artifact report copies');
  });

  it('rejects copies with an extra test case', () => {
    const first = makeReport(
      '<testsuite tests="1" failures="1"><testcase name="check"><failure/></testcase></testsuite>',
    );
    const withExtra = makeReport(
      '<testsuite tests="2" failures="1">' +
        '<testcase name="check"><failure/></testcase>' +
        '<testcase name="extra"/>' +
        '</testsuite>',
    );
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings: [linkedFinding],
        inventory: [{ artifactId: 'artifact-a', scope }],
        reportCopies: [
          { artifactId: 'artifact-a', report: first },
          { artifactId: 'artifact-a', report: reorderReport(withExtra) },
        ],
        links: [{ artifactId: 'artifact-a', testIndex: 0, invariantId: linkedFinding.invariantId }],
        complete: true,
      }),
    ).toThrow('Conflicting SpecTrace artifact report copies');
  });

  it('retains incomplete and empty snapshot wording', () => {
    const empty = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings: [linkedFinding],
      inventory: [],
      reportCopies: [],
      links: [],
      complete: true,
    });
    expect(empty.card).toBe('No CI evidence available.');
    expect(empty.summary).toBe('No CI evidence available.');

    const incomplete = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings: [linkedFinding],
      inventory: [],
      reportCopies: [],
      links: [],
      complete: false,
    });
    expect(incomplete.card).toBe('CI evidence snapshot is incomplete.');
    expect(incomplete.summary).toBe('CI evidence snapshot is incomplete.');
  });
});
