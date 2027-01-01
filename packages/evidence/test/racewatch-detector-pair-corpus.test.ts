import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessRaceWatchFindings,
  type RaceWatchAccessMode,
  type RaceWatchDetectorReport,
  type RaceWatchMappedAccess,
  type RaceWatchPairFinding,
} from '../src/racewatch-detector-pairs.js';

type CorpusFinding = Omit<RaceWatchPairFinding, 'headSha'>;
type CorpusCase = {
  id: string;
  complete?: boolean;
  findings: CorpusFinding[];
  observations: { fingerprint: string; accesses: RaceWatchMappedAccess[] }[];
  expectedPromotions: string[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  assessorVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const scope = { installationId: 91, repositoryId: 73, headSha: 'c'.repeat(40) };
const profiles = [
  { tool: 'go-race-detector' as const, prefix: 'go-build/' },
  { tool: 'thread-sanitizer' as const, prefix: 'tsan-run/' },
] as const;
const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/racewatch-detector-pair-corpus-v1/corpus.json', import.meta.url),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('racewatch-detector-pair-corpus-v1');
  expect(corpus.assessorVersion).toBe('1.0.0');
  expect(corpus.scope).toMatch(/no source code is executed and no detector is run/i);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'two-findings-share-an-access',
    'sites-in-separate-reports-do-not-form-a-pair',
    'reversed-access-order',
    'changed-access-mode',
    'failed-collection',
    'clean-control',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  for (const entry of corpus.cases) {
    expect(new Set(entry.findings.map(({ fingerprint }) => fingerprint)).size).toBe(
      entry.findings.length,
    );
    expect(
      entry.expectedPromotions.every((fingerprint) =>
        entry.findings.some((finding) => finding.fingerprint === fingerprint),
      ),
    ).toBe(true);
  }
  return corpus;
}

function makeReport(
  entry: CorpusCase,
  profile: (typeof profiles)[number],
): RaceWatchDetectorReport {
  const sourceMappings: Record<string, string> = {};
  const mapAccess = (access: RaceWatchMappedAccess, index: number) => {
    const source = `${profile.prefix}${index}-${access.path}`;
    sourceMappings[source] = access.path;
    return {
      source,
      line: access.line,
      column: access.column,
      mode: access.mode as RaceWatchAccessMode,
    };
  };
  const findings = entry.observations.map((observation) => ({
    fingerprint: observation.fingerprint,
    accesses: [
      mapAccess(observation.accesses[0]!, 0),
      mapAccess(observation.accesses[1]!, 1),
    ] as const,
  }));
  return {
    ...scope,
    tool: profile.tool,
    independentlyAttested: true,
    processSucceeded: true,
    sourceMappings,
    findings,
  };
}

function scoreOneToOne(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const key of actual) {
    const index = remaining.indexOf(key);
    if (index >= 0) {
      remaining.splice(index, 1);
      truePositives++;
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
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

function promotedKeys(entry: CorpusCase, reports: readonly RaceWatchDetectorReport[]) {
  const result = assessRaceWatchFindings(
    scope,
    entry.findings.map((finding) => ({ ...finding, headSha: scope.headSha })),
    {
      complete: entry.complete ?? true,
      reports,
    },
  );
  return result.findings
    .filter((finding) => finding.evidenceLevel === 'test_reproduced')
    .map((finding) => `${entry.id}/${finding.fingerprint}`)
    .sort();
}

describe('RaceWatch detector pair corpus v1', () => {
  it('replays pinned finding-level promotions with parity across normalized tool profiles', () => {
    const corpus = loadCorpus();
    const expected: string[] = [];
    const actualByProfile = profiles.map(() => [] as string[]);

    for (const entry of corpus.cases) {
      const expectedCase = entry.expectedPromotions.map(
        (fingerprint) => `${entry.id}/${fingerprint}`,
      );
      expected.push(...expectedCase);
      const profileResults = profiles.map((profile) =>
        promotedKeys(entry, [makeReport(entry, profile)]),
      );
      expect(profileResults[0]).toEqual(profileResults[1]);
      expect(profileResults[0]).toEqual(expectedCase.sort());
      profileResults.forEach((keys, index) => actualByProfile[index]!.push(...keys));
    }

    const goScore = scoreOneToOne(expected, actualByProfile[0]!);
    const tsanScore = scoreOneToOne(expected, actualByProfile[1]!);
    expect(goScore).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(tsanScore).toEqual(goScore);
  });

  it('does not let duplicate corroboration inflate one-to-one precision or recall', () => {
    const entry = loadCorpus().cases.find(({ id }) => id === 'two-findings-share-an-access')!;
    const profile = profiles[0];
    const report = makeReport(entry, profile);
    const actual = promotedKeys(entry, [report, report]).map((key) => key);
    const expected = entry.expectedPromotions.map((fingerprint) => `${entry.id}/${fingerprint}`);
    expect(actual).toHaveLength(2);
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expected, [...actual, ...actual])).toMatchObject({
      truePositives: 2,
      falsePositives: 2,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 2,
      precision: 0.5,
      recall: 1,
    });
  });
});
