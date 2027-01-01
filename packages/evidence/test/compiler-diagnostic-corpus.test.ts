import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateFrontendTscDiagnostics } from '../src/frontend-tsc-diagnostics.js';

interface Diagnostic {
  code: number;
  category: 'error' | 'warning' | 'suggestion' | 'message';
  path?: string;
  span?: { startLine: number; startColumn: number; endLine: number; endColumn: number };
}
interface CorpusProject {
  id: string;
  status: 'succeeded' | 'partial' | 'missing' | 'failed';
  configPath: string;
  diagnostics: Diagnostic[];
}
interface CorpusCase {
  id: string;
  projects: CorpusProject[];
  findings: {
    id: string;
    evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
  }[];
  links: { findingId: string; projectId: string; diagnosticIndex: number; verified: true }[];
  expectedNewlySupported: string[];
  expectedLevels: Record<string, string>;
  message: string;
}
interface Corpus {
  version: number;
  scope: { installationId: number; repositoryId: number; headSha: string };
  cases: CorpusCase[];
  negativeControl: { expected: string[]; wrongLabel: string };
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/compiler-diagnostic-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;
const version = '5.9.3';
const run = (testCase: CorpusCase, scope = corpus.scope) =>
  evaluateFrontendTscDiagnostics({
    scope,
    complete: true,
    otherCiEvidencePresent: false,
    projects: testCase.projects.map((project) => ({
      ...scope,
      ...project,
      pinnedVersion: version,
      executedVersion: version,
    })),
    findings: testCase.findings,
    links: testCase.links,
  });
const newlySupported = (testCase: CorpusCase, result: ReturnType<typeof run>) =>
  result.findings
    .filter(
      (finding) =>
        testCase.findings.find((original) => original.id === finding.id)?.evidenceLevel ===
          'model_inferred' && finding.evidenceLevel === 'static_tool',
    )
    .map((finding) => finding.id)
    .sort();
const score = (expected: string[], actual: string[]) => {
  const remaining = new Set(expected);
  let truePositives = 0;
  let falsePositives = 0;
  for (const label of actual) {
    if (remaining.delete(label)) truePositives += 1;
    else falsePositives += 1;
  }
  return {
    truePositives,
    falsePositives,
    falseNegatives: remaining.size,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / expected.length,
  };
};

describe('FrontendForge compiler diagnostic corpus v1', () => {
  it('replays every versioned case with independently authored finding and message labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'shared-source-location-project-identity',
      'project-wide-error',
      'clean-build',
      'partial-build',
      'missing-output',
      'failed-setup',
    ]);
    for (const testCase of corpus.cases) {
      const result = run(testCase);
      expect(
        Object.fromEntries(result.findings.map(({ id, evidenceLevel }) => [id, evidenceLevel])),
      ).toEqual(testCase.expectedLevels);
      expect(result.card).toBe(testCase.message);
      expect(result.summary).toBe(testCase.message);
      expect(newlySupported(testCase, result)).toEqual([...testCase.expectedNewlySupported].sort());

      // Independently enforce the static evidence ceiling for new compiler-backed promotions.
      for (const finding of result.findings) {
        const original = testCase.findings.find(({ id }) => id === finding.id);
        if (
          original?.evidenceLevel === 'model_inferred' &&
          finding.evidenceLevel !== 'model_inferred'
        )
          expect(finding.evidenceLevel).toBe('static_tool');
      }
    }
  });

  it('scores exact newly supported finding IDs one to one and rejects a deliberately wrong label', () => {
    const actual = corpus.cases.flatMap((testCase) => newlySupported(testCase, run(testCase)));
    const expected = corpus.cases.flatMap(({ expectedNewlySupported }) => expectedNewlySupported);
    expect(score(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(expected, [corpus.negativeControl.wrongLabel, ...actual.slice(1)])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(corpus.negativeControl.expected).toEqual(expected);
  });

  it('rejects stale version and head outside the measured corpus', () => {
    const measured = corpus.cases[0]!;
    expect(() =>
      evaluateFrontendTscDiagnostics({
        scope: corpus.scope,
        complete: true,
        otherCiEvidencePresent: false,
        projects: measured.projects.map((project) => ({
          ...corpus.scope,
          ...project,
          pinnedVersion: version,
          executedVersion: '5.8.4',
        })),
        findings: measured.findings,
        links: measured.links,
      }),
    ).toThrow();
    expect(() =>
      evaluateFrontendTscDiagnostics({
        scope: corpus.scope,
        complete: true,
        otherCiEvidencePresent: false,
        projects: measured.projects.map((project) => ({
          ...corpus.scope,
          ...project,
          headSha: 'b'.repeat(40),
          pinnedVersion: version,
          executedVersion: version,
        })),
        findings: measured.findings,
        links: measured.links,
      }),
    ).toThrow();
  });
});
