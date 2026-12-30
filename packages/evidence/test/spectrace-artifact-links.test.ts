import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceCiWithArtifacts } from '../src/spectrace-artifact-links.js';

const scope = {
  tenantId: 'tenant-a',
  installationId: 101,
  repositoryId: 202,
  headSha: 'a'.repeat(40),
};
const provenance = { toolName: 'fixture-runner', toolVersion: '1.0', tier: 1 as const };
const finding = {
  invariantId: 'invoice-total',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};

function report(xml: string) {
  return normalizeJunit(Buffer.from(xml), provenance, []);
}

describe('SpecTrace artifact links', () => {
  it('binds separately deserialized report copies by stable artifact ID', () => {
    const xml = '<testsuite><testcase name="same display name"><failure/></testcase></testsuite>';
    const result = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings: [finding],
      inventory: [{ artifactId: 'artifact-a', scope }],
      reportCopies: [
        { artifactId: 'artifact-a', report: report(xml) },
        { artifactId: 'artifact-a', report: report(xml) },
      ],
      links: [{ artifactId: 'artifact-a', testIndex: 0, invariantId: finding.invariantId }],
      complete: true,
    });

    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('rejects links to unknown artifacts', () => {
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings: [finding],
        inventory: [{ artifactId: 'known', scope }],
        reportCopies: [
          {
            artifactId: 'known',
            report: report('<testsuite name="suite"><testcase name="case"/></testsuite>'),
          },
        ],
        links: [{ artifactId: 'missing', testIndex: 0, invariantId: finding.invariantId }],
        complete: true,
      }),
    ).toThrow('Invalid SpecTrace artifact link');
  });

  it('rejects an inventory report from a stale head', () => {
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings: [finding],
        inventory: [{ artifactId: 'stale', scope: { ...scope, headSha: 'b'.repeat(40) } }],
        reportCopies: [
          {
            artifactId: 'stale',
            report: report('<testsuite name="suite"><testcase name="case"/></testsuite>'),
          },
        ],
        links: [],
        complete: true,
      }),
    ).toThrow('SpecTrace CI scope mismatch');
  });

  it('rejects duplicate case indexes for an artifact even across separate link records', () => {
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings: [finding],
        inventory: [{ artifactId: 'artifact-a', scope }],
        reportCopies: [
          {
            artifactId: 'artifact-a',
            report: report(
              '<testsuite name="suite"><testcase name="case"><failure/></testcase></testsuite>',
            ),
          },
          {
            artifactId: 'artifact-a',
            report: report(
              '<testsuite name="suite"><testcase name="case"><failure/></testcase></testsuite>',
            ),
          },
        ],
        links: [
          { artifactId: 'artifact-a', testIndex: 0, invariantId: 'invoice-total' },
          { artifactId: 'artifact-a', testIndex: 0, invariantId: 'another-invariant' },
        ],
        complete: true,
      }),
    ).toThrow('Invalid SpecTrace artifact link');
  });

  it('does not transfer links between artifacts that contain the same test name', () => {
    const xml = '<testsuite><testcase name="same name"><failure/></testcase></testsuite>';
    const result = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings: [finding],
      inventory: [
        { artifactId: 'unlinked', scope },
        { artifactId: 'linked', scope },
      ],
      reportCopies: [
        { artifactId: 'unlinked', report: report(xml) },
        { artifactId: 'linked', report: report(xml) },
      ],
      links: [{ artifactId: 'linked', testIndex: 0, invariantId: 'another-invariant' }],
      complete: true,
    });

    expect(result.findings).toEqual([finding]);
  });

  it('preserves failed-only promotion and empty versus incomplete messages', () => {
    const passed = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings: [finding],
      inventory: [{ artifactId: 'pass', scope }],
      reportCopies: [
        {
          artifactId: 'pass',
          report: report('<testsuite name="suite"><testcase name="case"/></testsuite>'),
        },
      ],
      links: [{ artifactId: 'pass', testIndex: 0, invariantId: finding.invariantId }],
      complete: true,
    });
    expect(passed.findings).toEqual([finding]);

    const absent = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings: [finding],
      inventory: [],
      reportCopies: [],
      links: [],
      complete: true,
    });
    const incomplete = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings: [finding],
      inventory: [],
      reportCopies: [],
      links: [],
      complete: false,
    });
    expect(absent.card).toBe('No CI evidence available.');
    expect(incomplete.card).toBe('CI evidence snapshot is incomplete.');
  });
});
