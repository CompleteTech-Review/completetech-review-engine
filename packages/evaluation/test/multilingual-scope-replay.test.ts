import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadScopingCorpus, type ScopingCorpus } from '../src/scoping-corpus.js';
import { compareScopingReleases } from '../src/scope-release-comparison.js';
import type { ScopingReplay } from '../src/scoping-score.js';

const corpusPath = resolve('../../fixtures/evaluation/multilingual-scope-replay-v1/corpus.json');
const temporary: string[] = [];
const baselineReplay = (): ScopingReplay => ({
  fixtureVersion: 'scoping-v1',
  cases: [
    {
      caseId: 'community-intake',
      completed: true,
      rounds: 5,
      requirements: [
        { requirementId: 'r1', answerIds: ['a3', 'a5'], covered: true },
        { requirementId: 'r2', answerIds: ['a4'], covered: true },
        { requirementId: 'r3', answerIds: ['a6'], covered: true },
      ],
      contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
    },
    {
      caseId: 'event-checkin',
      completed: true,
      rounds: 4,
      requirements: [
        { requirementId: 'r1', answerIds: ['a3', 'a5'], covered: true },
        { requirementId: 'r2', answerIds: ['a4'], covered: true },
        { requirementId: 'r3', answerIds: ['a6'], covered: true },
      ],
      contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
    },
  ],
});

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('multilingual scoping release replay', () => {
  it('loads the separate fictional corpus and reports the coupled requirement coverage regression', async () => {
    const corpus = await loadScopingCorpus(corpusPath);
    expect(corpus.cases.map((item) => item.id)).toEqual(['community-intake', 'event-checkin']);
    expect(corpus.cases.flatMap((item) => item.requirements)).toHaveLength(6);
    expect(corpus.cases[0]!.contradictions[0]!.resolutionAnswerId).toBe('a3');
    expect(corpus.cases[0]!.requirements[1]!.text).toMatch(/screen-reader/i);

    const candidate = baselineReplay();
    candidate.cases[0]!.requirements[0]!.covered = false;
    const result = compareScopingReleases({
      baselineRelease: 'multilingual-rubric-1.0',
      candidateRelease: 'multilingual-rubric-1.1',
      rubricId: 'locale-guard+access-first@0.1.0',
      corpus,
      baseline: baselineReplay(),
      candidate,
      tolerance: {
        version: 1,
        maxAdverseChange: {
          contradictionsCaught: 0,
          requirementCoverage: 0,
          roundsToCompletion: 0,
        },
      },
    });
    expect(result).toMatchObject({
      fixtureVersion: 'scoping-v1',
      metrics: {
        requirementCoverage: {
          baseline: { numerator: 6, denominator: 6, score: 1 },
          candidate: { numerator: 5, denominator: 6, score: 5 / 6 },
          result: 'regression',
        },
        contradictionsCaught: {
          baseline: { numerator: 2, denominator: 2, score: 1 },
          candidate: { numerator: 2, denominator: 2, score: 1 },
          change: 0,
          result: 'within-tolerance',
        },
        roundsToCompletion: {
          baseline: { numerator: 9, denominator: 2, score: 4.5 },
          candidate: { numerator: 9, denominator: 2, score: 4.5 },
          change: 0,
          result: 'within-tolerance',
        },
      },
      result: 'regression',
    });
    expect(result.metrics.requirementCoverage.change).toBeCloseTo(-1 / 6);
  });

  it('rejects an answer reference borrowed from another case', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'multilingual-scope-'));
    temporary.push(directory);
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as ScopingCorpus;
    corpus.cases[0]!.requirements[0]!.answerIds = ['b6'];
    const path = join(directory, 'corpus.json');
    await writeFile(path, JSON.stringify(corpus));
    await expect(loadScopingCorpus(path)).rejects.toThrow('Invalid scoping corpus');
  });
});
