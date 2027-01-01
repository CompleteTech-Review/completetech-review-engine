import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateReleasePlatformTestBinding } from '../src/release-platform-test-binding.js';

type Status = 'passed' | 'failed' | 'skipped';
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  test: { name: string; classname: string; path: string };
  rotations: {
    id: string;
    statuses: Record<string, Status>;
    expectedPromotions: { findingId: string; expectedPlatform: string }[];
  }[];
  validNegativeCases: {
    id: string;
    complete: boolean;
    reports: { platform: string; artifactId: string; status: Status }[];
    findingPlatform: string;
    startingLevel?: 'model_inferred' | 'runtime_verified';
    expectedLevel: 'model_inferred' | 'runtime_verified';
    expectedMatches: number;
  }[];
  rejectedInventories: {
    id: string;
    reason: string;
    reports: { platform: string; artifactId: string; status: Status }[];
  }[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/release-platform-evidence-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const platforms = ['linux-x64', 'windows-x64', 'macos-arm64'];

function makeReport(platform: string, artifactId: string, status: Status) {
  const result =
    status === 'failed'
      ? '<failure message="synthetic failure"/>'
      : status === 'skipped'
        ? '<skipped/>'
        : '';
  const xml = `<testsuite><testcase name="${corpus.test.name}" classname="${corpus.test.classname}" file="${corpus.test.path}">${result}</testcase></testsuite>`;
  return {
    ...scope,
    platform,
    artifactId,
    report: normalizeJunit(
      Buffer.from(xml),
      {
        toolName: 'migration-compatibility-tests',
        toolVersion: '1',
        tier: 1,
      },
      [],
    ),
  };
}

function finding(
  findingId: string,
  expectedPlatform: string,
  evidenceLevel: 'model_inferred' | 'runtime_verified' = 'model_inferred',
) {
  return {
    findingId,
    expectedPlatform,
    evidenceLevel,
    test: corpus.test,
  };
}

function scoreOneToOne(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const identity of actual) {
    const index = unmatched.indexOf(identity);
    if (index !== -1) {
      truePositives += 1;
      unmatched.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('ReleaseGuard platform evidence corpus v1', () => {
  it('scores hand-labeled finding and platform promotions across balanced outcome rotations', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('release-platform-evidence-v1');
    expect(corpus.agentId).toBe('releaseguard');
    expect(corpus.checkerVersion).toBe('release-platform-test-binding');
    expect(corpus.rotations.map(({ id }) => id)).toEqual([
      'linux-fails-windows-passes-macos-skips',
      'windows-fails-macos-passes-linux-skips',
      'macos-fails-linux-passes-windows-skips',
    ]);

    const expectedAll: string[] = [];
    const actualAll: string[] = [];
    for (const rotation of corpus.rotations) {
      const reports = platforms.map((platform) =>
        makeReport(platform, `${rotation.id}:${platform}`, rotation.statuses[platform]!),
      );
      const findings = platforms.map((platform) =>
        finding(`compat-${platform.split('-')[0]}`, platform),
      );
      const result = evaluateReleasePlatformTestBinding({
        scope,
        complete: true,
        reports,
        findings,
      });
      expect(
        reports.reduce((count, item) => count + item.report.summary.failed, 0),
        rotation.id,
      ).toBe(1);

      const expected = rotation.expectedPromotions.map(
        ({ findingId, expectedPlatform }) => `${findingId}\0${expectedPlatform}`,
      );
      const actual = result.findings.flatMap((entry, index) =>
        entry.evidenceLevel === 'test_reproduced'
          ? [`${findings[index]!.findingId}\0${findings[index]!.expectedPlatform}`]
          : [],
      );
      expect(scoreOneToOne(expected, actual), rotation.id).toEqual({
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: 1,
        recallDenominator: 1,
        precision: 1,
        recall: 1,
      });
      expectedAll.push(...expected);
      actualAll.push(...actual);

      // Report indices in the result refer to the caller's current input order.
      const shuffledReports = [reports[2]!, reports[0]!, reports[1]!];
      const shuffledFindings = [findings[2]!, findings[0]!, findings[1]!];
      const shuffled = evaluateReleasePlatformTestBinding({
        scope,
        complete: true,
        reports: shuffledReports,
        findings: shuffledFindings,
      });
      for (const [findingIndex, evaluated] of shuffled.findings.entries()) {
        const expectedFailure =
          rotation.statuses[shuffledFindings[findingIndex]!.expectedPlatform] === 'failed';
        if (expectedFailure) {
          expect(evaluated.evidenceLevel).toBe('test_reproduced');
          expect(evaluated.matches).toHaveLength(1);
          const match = evaluated.matches[0]!;
          expect(shuffledReports[match.reportIndex]!.platform).toBe(
            shuffledFindings[findingIndex]!.expectedPlatform,
          );
          expect(
            shuffledReports[match.reportIndex]!.report.testCases[match.testIndex]!.status,
          ).toBe('failed');
        } else {
          expect(evaluated.evidenceLevel).toBe('model_inferred');
          expect(evaluated.matches).toEqual([]);
        }
      }
    }
    expect(scoreOneToOne(expectedAll, actualAll)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps valid negative and indeterminate cases outside promotion scoring', () => {
    expect(corpus.validNegativeCases.map(({ id }) => id)).toEqual([
      'missing-platform-discovery',
      'conflicting-same-platform-observations',
      'stronger-existing-evidence',
      'incomplete-discovery',
    ]);
    for (const item of corpus.validNegativeCases) {
      const result = evaluateReleasePlatformTestBinding({
        scope,
        complete: item.complete,
        reports: item.reports.map(({ platform, artifactId, status }) =>
          makeReport(platform, artifactId, status),
        ),
        findings: [finding(`negative:${item.id}`, item.findingPlatform, item.startingLevel)],
      });
      expect(result.findings[0]!.evidenceLevel, item.id).toBe(item.expectedLevel);
      expect(result.findings[0]!.matches, item.id).toHaveLength(item.expectedMatches);
      if (!item.complete)
        expect(result.card).toBe('ReleaseGuard CI evidence availability is unknown.');
    }
  });

  it('rejects malformed inventories separately from valid negative observations', () => {
    for (const item of corpus.rejectedInventories) {
      expect(
        () =>
          evaluateReleasePlatformTestBinding({
            scope,
            complete: true,
            reports: item.reports.map(({ platform, artifactId, status }) =>
              makeReport(platform, artifactId, status),
            ),
            findings: [finding(`rejected:${item.id}`, 'linux-x64')],
          }),
        item.id,
      ).toThrow(item.reason);
    }
  });
});
