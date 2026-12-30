import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectDocAnchorRetargeting,
  DOC_ANCHOR_RETARGETING_VERSION,
  type DocAnchorRetargetingDiagnostic,
  type DocRetargetingSnapshot,
} from '../src/doc-anchor-retargeting.js';

type Retargeted = Extract<DocAnchorRetargetingDiagnostic, { status: 'retargeted' }>;
type Inconclusive = Extract<DocAnchorRetargetingDiagnostic, { status: 'inconclusive' }>;
type Expected = (Retargeted & { caseId: string }) | (Inconclusive & { caseId: string });
type CorpusCase = {
  id: string;
  description: string;
  base: DocRetargetingSnapshot;
  head: DocRetargetingSnapshot;
  expected: Expected[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/anchor-target-identity-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const REQUIRED_CASE_IDS = [
  'seeded-duplicate-suffix-retarget',
  'same-page-encoded-fragment-retarget',
  'relative-query-encoded-fragment-retarget',
  'corrected-link-to-shifted-suffix',
  'independent-clean-line-shift',
  'ambiguous-anchor-inventories',
] as const;

function identity(observation: Expected): string {
  if (observation.status === 'retargeted') {
    return JSON.stringify([
      observation.caseId,
      observation.status,
      observation.occurrenceId,
      observation.sourcePath,
      observation.line,
      observation.targetPath,
      observation.previousHeading,
      observation.currentHeading,
    ]);
  }
  return JSON.stringify([
    observation.caseId,
    observation.status,
    observation.reason,
    observation.occurrenceId,
    observation.sourcePath,
    observation.line,
    observation.targetPath,
  ]);
}

function scoreOneToOne(expected: readonly Expected[], actual: readonly Expected[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(identity(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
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
  expect(corpus.corpusId).toBe('anchor-target-identity-corpus-v1');
  expect(corpus.agentId).toBe('docsmith');
  expect(corpus.checkerVersion).toBe(DOC_ANCHOR_RETARGETING_VERSION);
  expect(corpus.scope).toMatch(/no network requests/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    for (const label of entry.expected) expect(label.caseId).toBe(entry.id);
  }
  return corpus;
}

function observe(
  caseId: string,
  result: ReturnType<typeof detectDocAnchorRetargeting>,
): Expected[] {
  return result.diagnostics.map((diagnostic) => ({ caseId, ...diagnostic }));
}

describe('DocSmith anchor target identity corpus v1', () => {
  it('matches independently labeled retargets one to one and keeps unresolved cases unscored', () => {
    const corpus = loadCorpus();
    const expectedScored: Expected[] = [];
    const actualScored: Expected[] = [];
    const expectedUnscored: Expected[] = [];
    const actualUnscored: Expected[] = [];

    for (const entry of corpus.cases) {
      const result = detectDocAnchorRetargeting({ base: entry.base, head: entry.head });
      expect(result.validatorVersion).toBe(DOC_ANCHOR_RETARGETING_VERSION);
      expect(result.evidenceLevel).toBe('static_tool');
      const actual = observe(entry.id, result);
      const expectedConfirmed = entry.expected.filter((item) => item.status === 'retargeted');
      const actualConfirmed = actual.filter((item) => item.status === 'retargeted');
      const expectedUnknown = entry.expected.filter((item) => item.status === 'inconclusive');
      const actualUnknown = actual.filter((item) => item.status === 'inconclusive');
      expect(scoreOneToOne(expectedConfirmed, actualConfirmed), `${entry.id}: confirmed`).toEqual({
        truePositives: expectedConfirmed.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: expectedConfirmed.length,
        recallDenominator: expectedConfirmed.length,
        precision: expectedConfirmed.length ? 1 : null,
        recall: expectedConfirmed.length ? 1 : null,
      });
      expect(
        scoreOneToOne(expectedUnknown, actualUnknown),
        `${entry.id}: unresolved`,
      ).toMatchObject({
        truePositives: expectedUnknown.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      expectedScored.push(...expectedConfirmed);
      actualScored.push(...actualConfirmed);
      expectedUnscored.push(...expectedUnknown);
      actualUnscored.push(...actualUnknown);
    }

    expect(scoreOneToOne(expectedScored, actualScored)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedUnscored, actualUnscored)).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect(actualUnscored.map((item) => item.status === 'inconclusive' && item.reason)).toEqual([
      'ambiguous-anchor',
    ]);
  });

  it('fails one-to-one matching when an independently written heading identity is perturbed', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'seeded-duplicate-suffix-retarget');
    expect(entry).toBeDefined();
    const actual = observe(
      entry!.id,
      detectDocAnchorRetargeting({ base: entry!.base, head: entry!.head }),
    );
    const wrongLabel = entry!.expected.map((item) =>
      item.status === 'retargeted'
        ? { ...item, currentHeading: { ...item.currentHeading, headingId: 'wrong-heading-id' } }
        : item,
    );
    expect(scoreOneToOne(wrongLabel, actual)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
