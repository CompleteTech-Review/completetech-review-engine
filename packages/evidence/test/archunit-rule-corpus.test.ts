import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  projectArchGuardCiFindings,
  type ArchGuardFinding,
  type ArchGuardRuleAssociation,
} from '../src/archguard-ci-findings.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const HEAD_SHA = 'a'.repeat(40);
const scope = { installationId: 1, repositoryId: 2, headSha: HEAD_SHA };
const evidenceCeilings = {
  'dependency-violation': 'test_reproduced',
  'unnecessary-coupling': 'static_tool',
  'refactoring-recommendation': 'static_tool',
} as const;

type Rule = { classname: string; name: string };
type Label = { findingId: string; rule: Rule };
type CorpusCase = {
  id: string;
  complete: boolean;
  xml: string;
  findings: {
    id: string;
    type: keyof typeof evidenceCeilings;
    evidenceLevel: ArchGuardFinding['evidenceLevel'];
  }[];
  associations: ArchGuardRuleAssociation[];
  expected: Label[];
};
type Corpus = { schemaVersion: number; corpusId: string; scope: string; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/archunit-rule-corpus-v1/corpus.json', import.meta.url),
);

function key(label: Label): string {
  return JSON.stringify([label.findingId, label.rule.classname, label.rule.name]);
}

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(key(observation));
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('archunit-rule-corpus-v1');
  expect(corpus.scope).toMatch(/no Java build or external CI/i);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'same-short-name-distinct-classes',
    'missing-and-conflicting-links',
    'skipped-case-is-clean',
    'failed-rule-over-ceiling',
    'incomplete-collection-unknown',
  ]);
  return corpus;
}

function replay(entry: CorpusCase) {
  const evidence = normalizeJunit(
    Buffer.from(entry.xml),
    { toolName: 'archunit', toolVersion: '1.3.0', tier: 1 },
    [],
  );
  const findings = entry.findings.map((item) => ({
    id: item.id,
    headSha: HEAD_SHA,
    evidenceLevel: item.evidenceLevel,
    architecture: { type: item.type },
  }));
  const result = projectArchGuardCiFindings({
    scope,
    evidenceCeilings,
    complete: entry.complete,
    reports: [{ ...scope, evidence }],
    findings,
    associations: entry.associations,
  });
  const actual = result.findings.flatMap((projected) => {
    if (projected.correlation !== 'matched') return [];
    const links = entry.associations.filter(({ findingId }) => findingId === projected.finding.id);
    return links.length === 1 ? [{ findingId: projected.finding.id, rule: links[0]!.rule }] : [];
  });
  return { result, actual };
}

describe('ArchGuard ArchUnit rule corpus v1', () => {
  it('replays normalized JUnit bytes and scores exact finding and rule identities', () => {
    const corpus = loadCorpus();
    const measured: ReturnType<typeof scoreOneToOne>[] = [];
    for (const entry of corpus.cases) {
      const { result, actual } = replay(entry);
      const score = scoreOneToOne(entry.expected, actual);
      expect(score.falsePositives, `${entry.id}: extra match`).toBe(0);
      expect(score.falseNegatives, `${entry.id}: missed match`).toBe(0);
      measured.push(score);
      if (entry.id === 'same-short-name-distinct-classes') {
        expect(result.findings.map(({ correlation }) => correlation)).toEqual([
          'matched',
          'unmatched',
        ]);
      }
      if (entry.id === 'missing-and-conflicting-links') {
        expect(result.findings.map(({ correlation }) => correlation)).toEqual([
          'missing_association',
          'conflicting_association',
        ]);
      }
      if (entry.id === 'failed-rule-over-ceiling') {
        expect(result.findings[0]).toEqual({
          finding: {
            id: 'refactor',
            headSha: HEAD_SHA,
            evidenceLevel: 'model_inferred',
            architecture: { type: 'refactoring-recommendation' },
          },
          correlation: 'matched',
          promoted: false,
        });
      }
      if (entry.id === 'incomplete-collection-unknown') {
        expect(result.availability).toBe('unknown');
        expect(result.findings[0]?.correlation).toBe('unknown');
      }
    }
    const expected = corpus.cases.flatMap(({ expected: labels }) => labels);
    const actual = corpus.cases.flatMap((entry) => replay(entry).actual);
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect(measured).toHaveLength(corpus.cases.length);
    const clean = corpus.cases.filter((entry) => entry.complete);
    const unknown = corpus.cases.filter((entry) => !entry.complete);
    expect(clean.every((entry) => replay(entry).result.availability === 'available')).toBe(true);
    expect(unknown.every((entry) => replay(entry).result.availability === 'unknown')).toBe(true);
  });

  it('detects an extra and a miss when an independent label is perturbed', () => {
    const corpus = loadCorpus();
    const labels = corpus.cases.flatMap(({ expected }) => expected);
    const actual = corpus.cases.flatMap((entry) => replay(entry).actual);
    const perturbed = labels.map((label, index) =>
      index === 0 ? { ...label, rule: { ...label.rule, classname: 'example.WrongRules' } } : label,
    );
    expect(scoreOneToOne(perturbed, actual)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('rejects scope-mismatched reports before they can score as positive', () => {
    const entry = loadCorpus().cases[0]!;
    const evidence = normalizeJunit(
      Buffer.from(entry.xml),
      { toolName: 'archunit', toolVersion: '1.3.0', tier: 1 },
      [],
    );
    const findings = entry.findings.map((item) => ({
      id: item.id,
      headSha: HEAD_SHA,
      evidenceLevel: item.evidenceLevel,
      architecture: { type: item.type },
    }));
    expect(() =>
      projectArchGuardCiFindings({
        scope,
        evidenceCeilings,
        complete: true,
        reports: [{ ...scope, headSha: 'b'.repeat(40), evidence }],
        findings,
        associations: entry.associations,
      }),
    ).toThrow(NormalizationError);
    expect(scoreOneToOne(entry.expected, [])).toMatchObject({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 1,
      precisionDenominator: 0,
      recallDenominator: 1,
    });
  });
});
