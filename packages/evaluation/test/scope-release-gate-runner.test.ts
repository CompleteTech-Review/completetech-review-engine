import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import { scopeReleaseGateMain } from '../src/scope-release-gate-runner.js';
import type { ScopingReplay } from '../src/scoping-score.js';

const corpusPath = resolve('../../fixtures/evaluation/scoping-v1/corpus.json');
const corpus = await loadScopingCorpus(corpusPath);
const folders: string[] = [];
type LabelChange = { gained: string[]; lost: string[] };
type GateReport = {
  result?: string;
  status?: string;
  metrics: { requirementCoverage: { change: number | null } };
  caseBreakdown: { requirementCoverage: LabelChange }[];
};

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'scope-release-gate-'));
  folders.push(directory);
  const outcome = (caseId: string, covered = true): ScopingReplay['cases'][number] => ({
    caseId,
    completed: true,
    rounds: 4,
    requirements: [
      { requirementId: 'r1', answerIds: ['a3'], covered },
      { requirementId: 'r2', answerIds: ['a4'], covered: true },
    ],
    contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
  });
  const baseline: ScopingReplay = {
    fixtureVersion: 'scoping-v1',
    cases: corpus.cases.map((item) => outcome(item.id)),
  };
  const candidate: ScopingReplay = {
    fixtureVersion: 'scoping-v1',
    cases: corpus.cases.map((item) => outcome(item.id)),
  };
  const tolerance = {
    version: 1,
    maxAdverseChange: { contradictionsCaught: 0, requirementCoverage: 0, roundsToCompletion: 0 },
  };
  const paths = {
    corpus: corpusPath,
    baseline: join(directory, 'baseline.json'),
    candidate: join(directory, 'candidate.json'),
    tolerance: join(directory, 'tolerance.json'),
  };
  await writeFile(paths.baseline, JSON.stringify(baseline));
  await writeFile(paths.candidate, JSON.stringify(candidate));
  await writeFile(paths.tolerance, JSON.stringify(tolerance));
  const argv = (override: Partial<typeof paths> = {}) => [
    '--corpus',
    override.corpus ?? paths.corpus,
    '--baseline',
    override.baseline ?? paths.baseline,
    '--candidate',
    override.candidate ?? paths.candidate,
    '--tolerance',
    override.tolerance ?? paths.tolerance,
    '--baseline-release',
    'release-a',
    '--candidate-release',
    'release-b',
    '--rubric-id',
    'rubric-v1',
  ];
  const run = async (args = argv()) => {
    const output: string[] = [];
    const code = await scopeReleaseGateMain(args, (text) => output.push(text));
    return { code, report: JSON.parse(output.join('')) as GateReport };
  };
  return { ...paths, baselineReplay: baseline, candidateReplay: candidate, run, argv };
}

afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('scope release gate runner', () => {
  it('accepts an exact caller supplied tolerance boundary and reports counts', async () => {
    const test = await setup();
    test.candidateReplay.cases[0]!.requirements[0]!.covered = false;
    await writeFile(test.candidate, JSON.stringify(test.candidateReplay));
    await writeFile(
      test.tolerance,
      JSON.stringify({
        version: 1,
        maxAdverseChange: {
          contradictionsCaught: 0,
          requirementCoverage: 1 / (corpus.cases.length * 2),
          roundsToCompletion: 0,
        },
      }),
    );
    const { code, report } = await test.run();
    expect(code).toBe(0);
    expect(report.result).toBe('within-tolerance');
    expect(report.metrics.requirementCoverage).toMatchObject({
      baseline: { numerator: 6, denominator: 6 },
      candidate: { numerator: 5, denominator: 6 },
      result: 'within-tolerance',
    });
    expect(report.caseBreakdown[0]!.requirementCoverage.lost).toEqual(['r1']);
  });

  it('returns a measured regression with case label losses', async () => {
    const test = await setup();
    test.candidateReplay.cases[0]!.requirements[0]!.covered = false;
    await writeFile(test.candidate, JSON.stringify(test.candidateReplay));
    const { code, report } = await test.run();
    expect(code).toBe(1);
    expect(report.result).toBe('regression');
    expect(report.caseBreakdown[0]!.requirementCoverage).toEqual({ gained: [], lost: ['r1'] });
  });

  it('shows offsetting label changes even when aggregate rates are unchanged', async () => {
    const test = await setup();
    test.candidateReplay.cases[0]!.requirements[0]!.covered = false;
    test.candidateReplay.cases[1]!.requirements[0]!.covered = true;
    test.baselineReplay.cases[1]!.requirements[0]!.covered = false;
    await writeFile(test.baseline, JSON.stringify(test.baselineReplay));
    await writeFile(test.candidate, JSON.stringify(test.candidateReplay));
    const { report } = await test.run();
    expect(report.metrics.requirementCoverage.change).toBe(0);
    expect(report.caseBreakdown.map((item) => item.requirementCoverage)).toContainEqual({
      gained: ['r1'],
      lost: [],
    });
    expect(report.caseBreakdown.map((item) => item.requirementCoverage)).toContainEqual({
      gained: [],
      lost: ['r1'],
    });
  });

  it('marks missing case measurements incomparable', async () => {
    const test = await setup();
    test.candidateReplay.cases.pop();
    await writeFile(test.candidate, JSON.stringify(test.candidateReplay));
    const { code, report } = await test.run();
    expect(code).toBe(1);
    expect(report.result).toBe('incomparable');
  });

  it('returns invalid input for mismatched fixture versions and malformed JSON', async () => {
    const test = await setup();
    test.candidateReplay.fixtureVersion = 'other';
    await writeFile(test.candidate, JSON.stringify(test.candidateReplay));
    expect((await test.run()).report.status).toBe('invalid-input-or-execution-failure');
    await writeFile(test.candidate, '{');
    expect((await test.run()).report.status).toBe('invalid-input-or-execution-failure');
  });

  it('keeps incomplete label outcomes separate from measured gains and losses', async () => {
    const test = await setup();
    test.candidateReplay.cases[0]!.requirements.pop();
    await writeFile(test.candidate, JSON.stringify(test.candidateReplay));
    const { report } = await test.run();
    expect(report.result).toBe('incomparable');
    expect(report.caseBreakdown[0]!.requirementCoverage).toEqual({ gained: [], lost: [] });
  });
});
