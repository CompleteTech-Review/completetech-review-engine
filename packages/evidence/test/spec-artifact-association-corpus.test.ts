import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceCiWithArtifacts } from '../src/spectrace-artifact-links.js';

interface CorpusCase {
  id: string;
  revision: string;
  findings: string[];
  inventory: string[];
  reports: {
    artifactId: string;
    xml: string;
    links: { testIndex: number; invariantId: string }[];
  }[];
  expectedPromoted: string[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/spec-artifact-association-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const scope = {
  tenantId: 'tenant-fictional',
  installationId: 711,
  repositoryId: 822,
  headSha: 'a'.repeat(40),
};
const provenance = { toolName: 'fictional-junit', toolVersion: '1', tier: 1 as const };
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};
const requiredCases = ['seeded-r101', 'corrected-r102', 'independent-clean-r103'];

function evaluate(item: CorpusCase, reverseReports = false) {
  const reports = reverseReports ? [...item.reports].reverse() : item.reports;
  return evaluateSpecTraceCiWithArtifacts({
    scope,
    findings: item.findings.map((invariantId) => ({
      invariantId,
      headSha: scope.headSha,
      evidenceLevel: 'model_inferred' as const,
    })),
    inventory: item.inventory.map((artifactId) => ({ artifactId, scope })),
    reportCopies: reports.map(({ artifactId, xml }) => ({
      artifactId,
      report: normalizeJunit(Buffer.from(xml), provenance, []),
    })),
    links: reports.flatMap(({ artifactId, links }) =>
      links.map((link) => ({ artifactId, ...link })),
    ),
    complete: true,
  });
}

function promoted(result: ReturnType<typeof evaluate>) {
  return result.findings
    .filter(({ evidenceLevel }) => evidenceLevel === 'test_reproduced')
    .map(({ invariantId }) => invariantId)
    .sort();
}

function score(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(label);
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('SpecTrace artifact association corpus v1', () => {
  it('replays fixed seeded, corrected, and independent clean revisions with exact labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCases].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
    expect(new Set(corpus.cases.map(({ revision }) => revision)).size).toBe(corpus.cases.length);

    const allActual: string[] = [];
    const allExpected: string[] = [];
    for (const item of corpus.cases) {
      const result = evaluate(item);
      const actual = promoted(result);
      expect(actual, item.id).toEqual([...item.expectedPromoted].sort());
      allActual.push(...actual);
      allExpected.push(...item.expectedPromoted);
      if (item.id === 'seeded-r101') {
        const statuses = result.findings.map(({ invariantId, evidenceLevel }) => [
          invariantId,
          evidenceLevel,
        ]);
        expect(statuses).toEqual([
          ['invoice-total', 'test_reproduced'],
          ['duplicate-guard', 'model_inferred'],
        ]);
      }
    }

    const measured = score(allActual, allExpected);
    console.info('SpecTrace artifact association local scores', measured);
    expect(measured).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(['invoice-total'], ['invoice-totals'])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('keeps equal case names artifact-local when the opposite outcomes reverse order', () => {
    const seeded = corpus.cases.find(({ id }) => id === 'seeded-r101')!;
    const reportCases = seeded.reports.map(
      ({ xml }) => normalizeJunit(Buffer.from(xml), provenance, []).testCases[0]!,
    );
    expect(reportCases.map(({ name, status }) => [name, status])).toEqual([
      ['same case name', 'failed'],
      ['same case name', 'passed'],
    ]);
    expect(promoted(evaluate(seeded, true))).toEqual(['invoice-total']);
  });

  it('rejects stale inventories and repeated case links, and excludes unmatched, skipped, and incomplete evidence', () => {
    const seeded = corpus.cases[0]!;
    const findings = seeded.findings.map((invariantId) => ({
      invariantId,
      headSha: scope.headSha,
      evidenceLevel: 'model_inferred' as const,
    }));
    const report = normalizeJunit(Buffer.from(seeded.reports[0]!.xml), provenance, []);
    const inventory = [{ artifactId: seeded.reports[0]!.artifactId, scope }];

    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings,
        inventory: [
          { artifactId: 'art-stale-fictional', scope: { ...scope, headSha: 'b'.repeat(40) } },
        ],
        reportCopies: [{ artifactId: 'art-stale-fictional', report }],
        links: [],
        complete: true,
      }),
    ).toThrow('SpecTrace CI scope mismatch');
    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings,
        inventory,
        reportCopies: [{ artifactId: inventory[0]!.artifactId, report }],
        links: [
          { artifactId: inventory[0]!.artifactId, testIndex: 0, invariantId: 'invoice-total' },
          { artifactId: inventory[0]!.artifactId, testIndex: 0, invariantId: 'duplicate-guard' },
        ],
        complete: true,
      }),
    ).toThrow('Invalid SpecTrace artifact link');

    expect(() =>
      evaluateSpecTraceCiWithArtifacts({
        scope,
        findings,
        inventory,
        reportCopies: [{ artifactId: inventory[0]!.artifactId, report }],
        links: [
          { artifactId: 'art-unmatched-fictional', testIndex: 0, invariantId: 'invoice-total' },
        ],
        complete: true,
      }),
    ).toThrow('Invalid SpecTrace artifact link');

    const unmatched = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings,
      inventory,
      reportCopies: [{ artifactId: inventory[0]!.artifactId, report }],
      links: [],
      complete: true,
    });
    expect(promoted(unmatched)).toEqual([]);

    const skipped = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings,
      inventory,
      reportCopies: [
        {
          artifactId: inventory[0]!.artifactId,
          report: normalizeJunit(
            Buffer.from(
              '<testsuite name="billing"><testcase name="same case name"><skipped/></testcase></testsuite>',
            ),
            provenance,
            [],
          ),
        },
      ],
      links: [{ artifactId: inventory[0]!.artifactId, testIndex: 0, invariantId: 'invoice-total' }],
      complete: true,
    });
    expect(promoted(skipped)).toEqual([]);

    const incomplete = evaluateSpecTraceCiWithArtifacts({
      scope,
      findings,
      inventory: [],
      reportCopies: [],
      links: [],
      complete: false,
    });
    expect(incomplete.card).toBe('CI evidence snapshot is incomplete.');
    expect(promoted(incomplete)).toEqual([]);
  });
});
