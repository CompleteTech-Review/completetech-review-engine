import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadScopingCorpus, type ScopingCorpus } from '../src/scoping-corpus.js';
import { compareScopingReleaseCaseDeltas } from '../src/scope-case-release-deltas.js';
import {
  compareScopingReleases,
  type ScopeReleaseComparisonInput,
} from '../src/scope-release-comparison.js';
import { scoreScopingReplay, type ScopingReplay } from '../src/scoping-score.js';

function adjacent(value: number, direction: -1 | 1): number {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value);
  let bits = view.getBigUint64(0);
  bits += value > 0 === direction > 0 ? 1n : -1n;
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}

/** Independently compute pooled totals and per-case stats from corpus + replay. */
function independentSummary(corpus: ScopingCorpus, replay: ScopingReplay) {
  const byCaseId = new Map(replay.cases.map((entry) => [entry.caseId, entry]));
  let requirementsExpected = 0;
  let requirementsCovered = 0;
  let contradictionsExpected = 0;
  let contradictionsCaught = 0;
  let completedRounds = 0;
  const reqRates: number[] = [];
  const contradictionRates: number[] = [];

  for (const item of corpus.cases) {
    const entry = byCaseId.get(item.id);
    requirementsExpected += item.requirements.length;
    contradictionsExpected += item.contradictions.length;

    if (!entry) continue;
    const cov = entry.requirements.filter((r) => r.covered).length;
    const caught = entry.contradictions.filter((c) => c.caught).length;
    requirementsCovered += cov;
    contradictionsCaught += caught;
    if (entry.completed && entry.rounds !== null) {
      completedRounds += entry.rounds;
    }
    reqRates.push(cov / item.requirements.length);
    if (item.contradictions.length > 0) {
      contradictionRates.push(caught / item.contradictions.length);
    }
  }

  return {
    caseCount: corpus.cases.length,
    requirementsExpected,
    requirementsCovered,
    contradictionsExpected,
    contradictionsCaught,
    completedRounds,
    pooledRequirementCoverage: requirementsCovered / requirementsExpected,
    pooledContradictionsCaught: contradictionsCaught / contradictionsExpected,
    meanRounds: completedRounds / corpus.cases.length,
    unweightedMeanRequirementCoverage:
      reqRates.reduce((sum, rate) => sum + rate, 0) / reqRates.length,
    unweightedMeanContradictionsCaught:
      contradictionRates.reduce((sum, rate) => sum + rate, 0) / contradictionRates.length,
  };
}

/** Fictional corpus: 1 long interview (6 reqs, 4 contradictions) + 3 short interviews (1 req each; 1 with 0 contradictions). */
function rawCorpus(reverseAnswers = false) {
  const cases = [
    {
      id: 'short-gamma-static',
      project: 'Static documentation microsite (fictional)',
      answers: [
        {
          id: 'a1',
          question: 'Should the site include user accounts?',
          answer: 'No user accounts or server sessions are needed.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a2',
          question: 'What build output is expected?',
          answer: 'Static HTML and assets deployed from the repository.',
          rubric: 'fictional-scope@1',
        },
      ],
      requirements: [
        {
          id: 'r1',
          text: 'Publish static HTML without user accounts.',
          status: 'decided',
          answerIds: ['a2'],
        },
      ],
      contradictions: [],
    },
    {
      id: 'long-billing-console',
      project: 'Billing operations console (fictional)',
      answers: [
        {
          id: 'a1',
          question: 'Should invoices be immutable?',
          answer: 'Yes, issued invoices are immutable.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a2',
          question: 'Can admins edit issued invoices?',
          answer: 'Admins may edit amounts in place.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a3',
          question: 'Which exports are required?',
          answer: 'CSV export only.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a4',
          question: 'Do finance teams need PDF statements?',
          answer: 'PDF statements are mandatory at launch.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a5',
          question: 'How long are audit logs kept?',
          answer: 'Keep logs for 30 days.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a6',
          question: 'What is the compliance retention rule?',
          answer: 'Retain audit logs for 7 years.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a7',
          question: 'Resolve invoice edits.',
          answer: 'Issued invoices remain immutable; use credit notes.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a8',
          question: 'Resolve export format.',
          answer: 'Support both CSV and PDF at launch.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a9',
          question: 'Resolve retention period.',
          answer: 'Retain audit logs for 7 years in cold storage.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a10',
          question: 'Confirm role access for credit notes and PDFs.',
          answer: 'Only billing admins issue credit notes; finance views PDFs.',
          rubric: 'fictional-scope@1',
        },
      ],
      requirements: [
        { id: 'r1', text: 'Issued invoices are immutable.', status: 'decided', answerIds: ['a1'] },
        {
          id: 'r2',
          text: 'Issue credit notes for adjustments.',
          status: 'decided',
          answerIds: ['a2'],
        },
        { id: 'r3', text: 'Provide CSV export.', status: 'decided', answerIds: ['a3'] },
        { id: 'r4', text: 'Provide PDF statements.', status: 'decided', answerIds: ['a4'] },
        { id: 'r5', text: 'Retain audit logs for 7 years.', status: 'decided', answerIds: ['a5'] },
        {
          id: 'r6',
          text: 'Restrict credit notes to admins.',
          status: 'decided',
          answerIds: ['a6'],
        },
      ],
      contradictions: [
        {
          id: 'c1',
          description: 'Immutable invoices conflict with in-place edits.',
          answerIds: ['a1', 'a2'],
          resolution: 'Use credit notes instead of editing issued invoices.',
          resolutionAnswerId: 'a7',
        },
        {
          id: 'c2',
          description: 'CSV-only export conflicts with mandatory PDF statements.',
          answerIds: ['a3', 'a4'],
          resolution: 'Support both CSV and PDF at launch.',
          resolutionAnswerId: 'a8',
        },
        {
          id: 'c3',
          description: '30-day log retention conflicts with 7-year compliance rule.',
          answerIds: ['a5', 'a6'],
          resolution: 'Retain audit logs for 7 years.',
          resolutionAnswerId: 'a9',
        },
        {
          id: 'c4',
          description: 'Credit-note authority vs. export access needed clarification.',
          answerIds: ['a7', 'a8'],
          resolution: 'Only billing admins issue credit notes; finance views PDFs.',
          resolutionAnswerId: 'a10',
        },
      ],
    },
    {
      id: 'short-alpha-service',
      project: 'Notification relay (fictional)',
      answers: [
        {
          id: 'a1',
          question: 'Are retries idempotent?',
          answer: 'Retries may duplicate emails.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a2',
          question: 'What is the duplicate limit?',
          answer: 'Zero duplicate notifications allowed.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a3',
          question: 'Resolve retry deduplication.',
          answer: 'Require idempotency keys on every relay request.',
          rubric: 'fictional-scope@1',
        },
      ],
      requirements: [
        {
          id: 'r1',
          text: 'Deduplicate relay requests with idempotency keys.',
          status: 'decided',
          answerIds: ['a3'],
        },
      ],
      contradictions: [
        {
          id: 'c1',
          description: 'Duplicate emails conflict with zero-duplicate rule.',
          answerIds: ['a1', 'a2'],
          resolution: 'Use idempotency keys on every relay request.',
          resolutionAnswerId: 'a3',
        },
      ],
    },
    {
      id: 'short-beta-webhook',
      project: 'Webhook verifier (fictional)',
      answers: [
        {
          id: 'a1',
          question: 'Are unsigned webhooks accepted?',
          answer: 'Accept unsigned payloads during testing.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a2',
          question: 'What is the production security rule?',
          answer: 'Reject every unsigned webhook.',
          rubric: 'fictional-scope@1',
        },
        {
          id: 'a3',
          question: 'Resolve signature enforcement.',
          answer: 'Verify HMAC signatures in all environments.',
          rubric: 'fictional-scope@1',
        },
      ],
      requirements: [
        {
          id: 'r1',
          text: 'Verify HMAC signatures on incoming webhooks.',
          status: 'decided',
          answerIds: ['a3'],
        },
      ],
      contradictions: [
        {
          id: 'c1',
          description: 'Unsigned testing conflicts with mandatory rejection.',
          answerIds: ['a1', 'a2'],
          resolution: 'Verify HMAC signatures in all environments.',
          resolutionAnswerId: 'a3',
        },
      ],
    },
  ];

  if (reverseAnswers) {
    for (const item of cases) {
      item.answers.reverse();
    }
  }
  return { version: 'scoping-v1' as const, cases };
}

function baselineReplay(): ScopingReplay {
  return {
    fixtureVersion: 'scoping-v1',
    cases: [
      {
        caseId: 'long-billing-console',
        completed: true,
        rounds: 8,
        requirements: [
          { requirementId: 'r1', answerIds: ['a1'], covered: true },
          { requirementId: 'r2', answerIds: ['a2'], covered: true },
          { requirementId: 'r3', answerIds: ['a3'], covered: true },
          { requirementId: 'r4', answerIds: ['a4'], covered: true },
          { requirementId: 'r5', answerIds: ['a5'], covered: true },
          { requirementId: 'r6', answerIds: ['a6'], covered: true },
        ],
        contradictions: [
          { contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true },
          { contradictionId: 'c2', answerIds: ['a3', 'a4'], caught: true },
          { contradictionId: 'c3', answerIds: ['a5', 'a6'], caught: true },
          { contradictionId: 'c4', answerIds: ['a7', 'a8'], caught: true },
        ],
      },
      {
        caseId: 'short-alpha-service',
        completed: true,
        rounds: 2,
        requirements: [{ requirementId: 'r1', answerIds: ['a3'], covered: false }],
        contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: false }],
      },
      {
        caseId: 'short-beta-webhook',
        completed: true,
        rounds: 2,
        requirements: [{ requirementId: 'r1', answerIds: ['a3'], covered: true }],
        contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
      },
      {
        caseId: 'short-gamma-static',
        completed: true,
        rounds: 1,
        requirements: [{ requirementId: 'r1', answerIds: ['a2'], covered: true }],
        contradictions: [],
      },
    ],
  };
}

function candidateReplay(): ScopingReplay {
  return {
    fixtureVersion: 'scoping-v1',
    cases: [
      {
        caseId: 'long-billing-console',
        completed: true,
        rounds: 9,
        requirements: [
          { requirementId: 'r1', answerIds: ['a1'], covered: true },
          { requirementId: 'r2', answerIds: ['a2'], covered: true },
          { requirementId: 'r3', answerIds: ['a3'], covered: true },
          { requirementId: 'r4', answerIds: ['a4'], covered: false },
          { requirementId: 'r5', answerIds: ['a5'], covered: false },
          { requirementId: 'r6', answerIds: ['a6'], covered: false },
        ],
        contradictions: [
          { contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true },
          { contradictionId: 'c2', answerIds: ['a3', 'a4'], caught: false },
          { contradictionId: 'c3', answerIds: ['a5', 'a6'], caught: false },
          { contradictionId: 'c4', answerIds: ['a7', 'a8'], caught: false },
        ],
      },
      {
        caseId: 'short-alpha-service',
        completed: true,
        rounds: 3,
        requirements: [{ requirementId: 'r1', answerIds: ['a3'], covered: true }],
        contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
      },
      {
        caseId: 'short-beta-webhook',
        completed: true,
        rounds: 2,
        requirements: [{ requirementId: 'r1', answerIds: ['a3'], covered: true }],
        contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
      },
      {
        caseId: 'short-gamma-static',
        completed: true,
        rounds: 2,
        requirements: [{ requirementId: 'r1', answerIds: ['a2'], covered: true }],
        contradictions: [],
      },
    ],
  };
}

let dir = '';
let corpus: ScopingCorpus;
let reorderedCorpus: ScopingCorpus;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ctr-scope-denominators-'));
  const corpusPath = join(dir, 'corpus.json');
  const reorderedPath = join(dir, 'corpus-reordered.json');
  await writeFile(corpusPath, JSON.stringify(rawCorpus(false)));
  await writeFile(reorderedPath, JSON.stringify(rawCorpus(true)));
  corpus = await loadScopingCorpus(corpusPath);
  reorderedCorpus = await loadScopingCorpus(reorderedPath);
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

function buildInput(
  targetCorpus: ScopingCorpus,
  baseline: ScopingReplay,
  candidate: ScopingReplay,
  maxAdverseChange = {
    contradictionsCaught: 2 / 6,
    requirementCoverage: 2 / 9,
    roundsToCompletion: 3 / 4,
  },
): ScopeReleaseComparisonInput {
  return {
    baselineRelease: 'fictional-1.0.0',
    candidateRelease: 'fictional-1.1.0',
    rubricId: 'fictional-scope-rubric@1',
    corpus: targetCorpus,
    baseline,
    candidate,
    tolerance: { version: 1, maxAdverseChange },
  };
}

describe('scoping release label denominators', () => {
  it('weights pooled labels over unweighted case means and uses case count for rounds', () => {
    const baseline = baselineReplay();
    const candidate = candidateReplay();

    const baseExpected = independentSummary(corpus, baseline);
    const candExpected = independentSummary(corpus, candidate);

    // Sanity check the Simpson's paradox: unweighted means move in the opposite direction.
    expect(candExpected.unweightedMeanRequirementCoverage).toBeGreaterThan(
      baseExpected.unweightedMeanRequirementCoverage,
    );
    expect(candExpected.pooledRequirementCoverage).toBeLessThan(
      baseExpected.pooledRequirementCoverage,
    );
    expect(candExpected.unweightedMeanContradictionsCaught).toBeGreaterThan(
      baseExpected.unweightedMeanContradictionsCaught,
    );
    expect(candExpected.pooledContradictionsCaught).toBeLessThan(
      baseExpected.pooledContradictionsCaught,
    );

    const baseScore = scoreScopingReplay(corpus, baseline);
    const candScore = scoreScopingReplay(corpus, candidate);

    expect(baseScore.aggregate).toMatchObject({
      status: 'complete',
      requirementsCovered: 8,
      requirementsExpected: 9,
      contradictionsCount: 5,
      contradictionsExpected: 6,
      requirementCoverage: baseExpected.pooledRequirementCoverage,
      contradictionsCaught: baseExpected.pooledContradictionsCaught,
      meanRoundsToCompletion: baseExpected.meanRounds,
    });
    expect(candScore.aggregate).toMatchObject({
      status: 'complete',
      requirementsCovered: 6,
      requirementsExpected: 9,
      contradictionsCount: 3,
      contradictionsExpected: 6,
      requirementCoverage: candExpected.pooledRequirementCoverage,
      contradictionsCaught: candExpected.pooledContradictionsCaught,
      meanRoundsToCompletion: candExpected.meanRounds,
    });

    // Zero-contradiction case has null contradictionsCaught but still contributes to rounds denominator.
    const gammaCase = baseScore.cases.find((item) => item.caseId === 'short-gamma-static')!;
    expect(gammaCase.contradictionsExpected).toBe(0);
    expect(gammaCase.contradictionsCaught).toBeNull();
    expect(gammaCase.roundsToCompletion).toBe(1);

    // At the exact pooled adverse-change boundary, every metric is within tolerance.
    const atBoundaryInput = buildInput(corpus, baseline, candidate);
    const atBoundary = compareScopingReleases(atBoundaryInput);
    expect(atBoundary.metrics).toMatchObject({
      requirementCoverage: {
        baseline: { score: 8 / 9, numerator: 8, denominator: 9 },
        candidate: { score: 6 / 9, numerator: 6, denominator: 9 },
        change: 6 / 9 - 8 / 9,
        result: 'within-tolerance',
      },
      contradictionsCaught: {
        baseline: { score: 5 / 6, numerator: 5, denominator: 6 },
        candidate: { score: 3 / 6, numerator: 3, denominator: 6 },
        change: 3 / 6 - 5 / 6,
        result: 'within-tolerance',
      },
      roundsToCompletion: {
        baseline: { score: 13 / 4, numerator: 13, denominator: 4 },
        candidate: { score: 16 / 4, numerator: 16, denominator: 4 },
        change: 16 / 4 - 13 / 4,
        result: 'within-tolerance',
      },
    });
    expect(atBoundary.result).toBe('within-tolerance');

    // One ULP below each pooled threshold flips every metric to regression.
    const strictInput = buildInput(corpus, baseline, candidate, {
      contradictionsCaught: adjacent(2 / 6, -1),
      requirementCoverage: adjacent(2 / 9, -1),
      roundsToCompletion: adjacent(3 / 4, -1),
    });
    const deltas = compareScopingReleaseCaseDeltas(strictInput);
    expect(deltas.comparison.result).toBe('regression');
    expect(deltas.comparison.metrics.requirementCoverage.result).toBe('regression');
    expect(deltas.comparison.metrics.contradictionsCaught.result).toBe('regression');
    expect(deltas.comparison.metrics.roundsToCompletion.result).toBe('regression');

    // Case deltas explain the pooled losses and offsetting recovery in corpus-ID order.
    expect(deltas.cases).toEqual([
      {
        caseId: 'long-billing-console',
        newlyMissedRequirementIds: ['r4', 'r5', 'r6'],
        recoveredRequirementIds: [],
        newlyMissedContradictionIds: ['c2', 'c3', 'c4'],
        recoveredContradictionIds: [],
        roundsToCompletionChange: 1,
      },
      {
        caseId: 'short-alpha-service',
        newlyMissedRequirementIds: [],
        recoveredRequirementIds: ['r1'],
        newlyMissedContradictionIds: [],
        recoveredContradictionIds: ['c1'],
        roundsToCompletionChange: 1,
      },
      {
        caseId: 'short-beta-webhook',
        newlyMissedRequirementIds: [],
        recoveredRequirementIds: [],
        newlyMissedContradictionIds: [],
        recoveredContradictionIds: [],
        roundsToCompletionChange: 0,
      },
      {
        caseId: 'short-gamma-static',
        newlyMissedRequirementIds: [],
        recoveredRequirementIds: [],
        newlyMissedContradictionIds: [],
        recoveredContradictionIds: [],
        roundsToCompletionChange: 1,
      },
    ]);
  });

  it('produces identical scores, gate results, and case deltas when answers and replay order are reversed', () => {
    const baseline = baselineReplay();
    const candidate = candidateReplay();
    const orderedResult = compareScopingReleaseCaseDeltas(buildInput(corpus, baseline, candidate));

    const reversedBaseline = baselineReplay();
    const reversedCandidate = candidateReplay();
    for (const replay of [reversedBaseline, reversedCandidate]) {
      replay.cases.reverse();
      for (const item of replay.cases) {
        item.requirements.reverse();
        item.contradictions.reverse();
        for (const req of item.requirements) req.answerIds.reverse();
        for (const con of item.contradictions) con.answerIds.reverse();
      }
    }

    const reorderedResult = compareScopingReleaseCaseDeltas(
      buildInput(reorderedCorpus, reversedBaseline, reversedCandidate),
    );
    expect(reorderedResult).toEqual(orderedResult);
    expect(scoreScopingReplay(reorderedCorpus, reversedBaseline)).toEqual(
      scoreScopingReplay(corpus, baseline),
    );
    expect(scoreScopingReplay(reorderedCorpus, reversedCandidate)).toEqual(
      scoreScopingReplay(corpus, candidate),
    );
  });

  it('marks missing case results as incomplete/incomparable and nulls only the affected case delta', () => {
    const baseline = baselineReplay();
    const candidate = candidateReplay();
    candidate.cases = candidate.cases.filter((item) => item.caseId !== 'short-beta-webhook');

    const candScore = scoreScopingReplay(corpus, candidate);
    expect(candScore.aggregate.status).toBe('incomplete');
    expect(candScore.aggregate.requirementCoverage).toBeNull();
    expect(candScore.aggregate.contradictionsCaught).toBeNull();
    expect(candScore.aggregate.meanRoundsToCompletion).toBeNull();
    expect(candScore.cases.find((item) => item.caseId === 'short-beta-webhook')?.status).toBe(
      'incomplete',
    );

    const deltas = compareScopingReleaseCaseDeltas(buildInput(corpus, baseline, candidate));
    expect(deltas.comparison.result).toBe('incomparable');
    expect(deltas.comparison.metrics.requirementCoverage.result).toBe('incomparable');
    expect(deltas.comparison.metrics.contradictionsCaught.result).toBe('incomparable');
    expect(deltas.comparison.metrics.roundsToCompletion.result).toBe('incomparable');
    expect(deltas.comparison.metrics.requirementCoverage.change).toBeNull();
    expect(deltas.comparison.metrics.contradictionsCaught.change).toBeNull();
    expect(deltas.comparison.metrics.roundsToCompletion.change).toBeNull();

    expect(deltas.cases.find((item) => item.caseId === 'short-beta-webhook')).toEqual({
      caseId: 'short-beta-webhook',
      newlyMissedRequirementIds: null,
      recoveredRequirementIds: null,
      newlyMissedContradictionIds: null,
      recoveredContradictionIds: null,
      roundsToCompletionChange: null,
    });
    expect(deltas.cases.find((item) => item.caseId === 'long-billing-console')).toEqual({
      caseId: 'long-billing-console',
      newlyMissedRequirementIds: ['r4', 'r5', 'r6'],
      recoveredRequirementIds: [],
      newlyMissedContradictionIds: ['c2', 'c3', 'c4'],
      recoveredContradictionIds: [],
      roundsToCompletionChange: 1,
    });
  });

  it('rejects a corpus containing an unresolved requirement status', async () => {
    const invalid = rawCorpus(false);
    invalid.cases[1]!.requirements[0]!.status = 'unresolved';
    const invalidPath = join(dir, 'unresolved-corpus.json');
    await writeFile(invalidPath, JSON.stringify(invalid));
    await expect(loadScopingCorpus(invalidPath)).rejects.toThrow('Invalid scoping corpus');
  });
});
