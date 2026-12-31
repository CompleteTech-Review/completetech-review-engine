import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import { evaluationDocumentDigest, type EvaluationCaseResult } from '@ctr/db';
import { composeConsolidatedReview, runMockReview, type MockReviewResult } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCase } from '../src/corpus.js';
import {
  aggregateEvaluationScores,
  EvaluationScoreError,
  scoreEvaluationCase,
} from '../src/scoring.js';

type ExpectedLabel = LoadedEvaluationCase['expected'][number];

interface ExpectedCounts {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  blockingTruePositives: number;
  blockingFalsePositives: number;
  expectedFindings: number;
  actualFindings: number;
  clean: boolean;
  falseBlock: boolean;
  inlineComments: number;
}

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');

function makeCase(
  id: string,
  path: string,
  source: string,
  expected: readonly ExpectedLabel[],
): LoadedEvaluationCase {
  return {
    id,
    path,
    headContent: source,
    repository: 'synthetic/synthetic-review-example',
    caseDigest: hash(`case:${id}`),
    baseDigest: hash(`base:${id}`),
    headDigest: hash(source),
    diffDigest: hash(`diff:${id}`),
    expected: [...expected],
  };
}

/**
 * Independent exhaustive field-by-field matcher used strictly as a differential
 * oracle for {@link scoreEvaluationCase}. It intentionally avoids stringified
 * identity keys so delimiter edge cases cannot mask bugs in the scorer.
 */
function referenceMatch(
  expected: readonly ExpectedLabel[],
  findings: readonly Finding[],
  blockingById: ReadonlyMap<string, boolean>,
  workflowBlocking: boolean,
  inlineComments: number,
): ExpectedCounts | 'conflict' {
  for (let i = 0; i < expected.length; i++) {
    const label = expected[i]!;
    let seenBlocking: boolean | undefined;
    for (const finding of findings) {
      if (
        label.file === finding.file &&
        label.severity === finding.severity &&
        label.title === finding.title &&
        label.line === finding.line
      ) {
        const blocking = blockingById.get(finding.id)!;
        if (seenBlocking !== undefined && seenBlocking !== blocking) {
          return 'conflict';
        }
        seenBlocking = blocking;
      }
    }
  }

  const matched = new Array<boolean>(expected.length).fill(false);
  let truePositives = 0;
  let falsePositives = 0;
  let blockingTruePositives = 0;
  let blockingFalsePositives = 0;

  for (const finding of findings) {
    let matchedIndex = -1;
    for (let i = 0; i < expected.length; i++) {
      if (matched[i]) continue;
      const label = expected[i]!;
      if (
        label.file === finding.file &&
        label.severity === finding.severity &&
        label.title === finding.title &&
        label.line === finding.line
      ) {
        matchedIndex = i;
        break;
      }
    }
    const blocking = blockingById.get(finding.id)!;
    if (matchedIndex >= 0) {
      matched[matchedIndex] = true;
      truePositives++;
      if (blocking) blockingTruePositives++;
    } else {
      falsePositives++;
      if (blocking) blockingFalsePositives++;
    }
  }

  const falseNegatives = matched.filter((used) => !used).length;
  const clean = expected.length === 0;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    blockingTruePositives,
    blockingFalsePositives,
    expectedFindings: expected.length,
    actualFindings: findings.length,
    clean,
    falseBlock: clean && workflowBlocking,
    inlineComments,
  };
}

/** Deterministic PRNG (Mulberry32) so every shuffle is reproducible. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function allPermutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const result: T[][] = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of allPermutations(rest)) {
      result.push([items[i]!, ...perm]);
    }
  }
  return result;
}

function expectCountsMatch(
  actual: EvaluationCaseResult,
  expected: ExpectedCounts,
  input: LoadedEvaluationCase,
  result: MockReviewResult,
  publication: ReturnType<typeof composeConsolidatedReview>,
  elapsedMs: number,
): void {
  expect({
    truePositives: actual.truePositives,
    falsePositives: actual.falsePositives,
    falseNegatives: actual.falseNegatives,
    blockingTruePositives: actual.blockingTruePositives,
    blockingFalsePositives: actual.blockingFalsePositives,
    expectedFindings: actual.expectedFindings,
    actualFindings: actual.actualFindings,
    clean: actual.clean,
    falseBlock: actual.falseBlock,
    inlineComments: actual.inlineComments,
  }).toEqual(expected);
  expect(actual.status).toBe('completed');
  expect(actual.caseId).toBe(input.id);
  expect(actual.caseDigest).toBe(input.caseDigest);
  expect(actual.headDigest).toBe(input.headDigest);
  expect(actual.resultDigest).toBe(evaluationDocumentDigest({ result, publication }));
  expect(actual.elapsedMs).toBe(elapsedMs);
  expect(actual.inputTokens).toBe(result.execution.usage.inputTokens);
  expect(actual.outputTokens).toBe(result.execution.usage.outputTokens);
  expect(Object.isFrozen(actual)).toBe(true);
}

let baseResult: MockReviewResult;
let cleanBaseResult: MockReviewResult;

const basePath = 'src/sample.ts';
const baseSource = 'export const value = eval("input");\n';
const cleanPath = 'src/clean.ts';
const cleanSource = 'export const value = 1;\n';

function buildFinding(
  template: Finding,
  id: string,
  spec: {
    file?: string | undefined;
    severity: 'blocker' | 'high' | 'medium';
    title: string;
    line?: number | undefined;
  },
): Finding {
  const created: Finding = {
    id,
    fingerprint: `fp-${id}`,
    agentId: template.agentId,
    title: spec.title,
    body: 'Synthetic evaluation body',
    severity: spec.severity,
    evidenceLevel: template.evidenceLevel,
    confidence: template.confidence,
    file: spec.file ?? template.file,
    status: 'open',
    headSha: template.headSha,
  };
  if (spec.line !== undefined) {
    created.line = spec.line;
  }
  return created;
}

function buildResult(
  template: MockReviewResult,
  findings: readonly Finding[],
  blockingChoices: readonly boolean[],
  options?: {
    blockingWorkflow?: boolean;
    reverseEvaluations?: boolean;
  },
): MockReviewResult {
  const blockingById = new Map<string, boolean>();
  const evalTemplate = template.decision.evaluations[0];
  const entries = findings.map((finding, index) => {
    const blocking = blockingChoices[index]!;
    blockingById.set(finding.id, blocking);
    return evalTemplate
      ? { ...evalTemplate, findingId: finding.id, blocking }
      : {
          findingId: finding.id,
          blocking,
          reason: blocking ? 'blocking' : 'non_blocking',
        };
  });
  const orderedEvaluations = options?.reverseEvaluations ? [...entries].reverse() : entries;
  const isBlocking = options?.blockingWorkflow ?? blockingChoices.some(Boolean);
  return {
    ...template,
    findings: [...findings],
    workflowState: {
      ...template.workflowState,
      state: isBlocking ? 'changes_requested' : 'approved_with_notes',
      blocking: isBlocking,
      requiresHuman: false,
    },
    decision: {
      ...template.decision,
      outcome: isBlocking ? 'blocking' : 'non_blocking',
      blocking: isBlocking,
      evaluations: orderedEvaluations,
    },
  };
}

function blockingMap(result: MockReviewResult): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const evaluation of result.decision.evaluations) {
    map.set(evaluation.findingId, evaluation.blocking);
  }
  return map;
}

beforeAll(async () => {
  baseResult = await runMockReview({
    tenantId: '00000000-0000-4000-8000-000000000001',
    repository: 'synthetic/synthetic-review-example',
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(hash(baseSource)),
    files: [{ path: basePath, content: baseSource }],
  });
  cleanBaseResult = await runMockReview({
    tenantId: '00000000-0000-4000-8000-000000000001',
    repository: 'synthetic/synthetic-review-example',
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(hash(cleanSource)),
    files: [{ path: cleanPath, content: cleanSource }],
  });
});

describe('scoreEvaluationCase differential label-index parity', () => {
  it('matches the exhaustive oracle across all permutations of expected and actual items', () => {
    const template = baseResult.findings[0]!;
    const labels: ExpectedLabel[] = [
      { file: basePath, severity: 'blocker', title: 'Alpha issue', line: 1 },
      { file: basePath, severity: 'high', title: 'Beta issue' },
      { file: basePath, severity: 'medium', title: 'Gamma issue', line: 4 },
    ];
    const findingSpecs = [
      { id: 'f-1', severity: 'blocker' as const, title: 'Alpha issue', line: 1, blocking: true },
      { id: 'f-2', severity: 'blocker' as const, title: 'Alpha issue', line: 1, blocking: true },
      { id: 'f-3', severity: 'high' as const, title: 'Beta issue', blocking: false },
      { id: 'f-4', severity: 'medium' as const, title: 'Unmatched extra', line: 9, blocking: true },
    ];

    const expectedPerms = allPermutations(labels);
    const findingPerms = allPermutations(findingSpecs);

    for (const [eIdx, expectedPerm] of expectedPerms.entries()) {
      const input = makeCase(`perm-${eIdx}`, basePath, baseSource, expectedPerm);
      for (const [fIdx, findingPerm] of findingPerms.entries()) {
        const findings = findingPerm.map((spec) =>
          buildFinding(template, spec.id, {
            severity: spec.severity,
            title: spec.title,
            line: spec.line,
          }),
        );
        const decisions = findingPerm.map((spec) => spec.blocking);
        const result = buildResult(baseResult, findings, decisions, {
          reverseEvaluations: (eIdx + fIdx) % 2 === 1,
        });
        const publication = composeConsolidatedReview(result);
        const reference = referenceMatch(
          input.expected,
          findings,
          blockingMap(result),
          result.workflowState.blocking,
          publication.review.comments.length,
        );
        expect(reference).not.toBe('conflict');
        const actual = scoreEvaluationCase(input, result, publication, 7);
        expectCountsMatch(actual, reference as ExpectedCounts, input, result, publication, 7);
      }
    }
  });

  it('distinguishes delimiter-containing titles without identity collisions', () => {
    const template = baseResult.findings[0]!;
    const trickyTitles = [
      'a|b|c',
      'a","b","c',
      '["src/sample.ts","blocker","x",1]',
      '["src/sample.ts","blocker","x",null]',
      'title\nwith\tcontrol\rchars',
      'escaped \\"quote\\" and \\\\ slash',
      'null',
      'prefix:1',
    ];
    const expected: ExpectedLabel[] = trickyTitles.map((title, index) => ({
      file: basePath,
      severity: index % 3 === 0 ? 'blocker' : index % 3 === 1 ? 'high' : 'medium',
      title,
      ...(index % 2 === 0 ? { line: index + 1 } : {}),
    }));
    // Add a collision-probe title that differs only by quotes/brackets/line presence
    expected.push({
      file: basePath,
      severity: 'blocker',
      title: 'title\nwith\tcontrol\rchars',
      line: 99,
    });

    const input = makeCase('delimiter-titles', basePath, baseSource, expected);
    const findings: Finding[] = [
      // Exact hits (including missing-line entries)
      ...expected.slice(0, 5).map((label, i) =>
        buildFinding(template, `hit-${i}`, {
          severity: label.severity,
          title: label.title,
          line: label.line,
        }),
      ),
      // Duplicate exact hit for a delimiter-containing title
      buildFinding(template, 'dup-delim', {
        severity: expected[2]!.severity,
        title: expected[2]!.title,
        line: expected[2]!.line,
      }),
      // Near-miss: defined line where expected has missing line
      buildFinding(template, 'miss-line-added', {
        severity: expected[1]!.severity,
        title: expected[1]!.title,
        line: 1,
      }),
      // Near-miss: missing line where expected has line 1
      buildFinding(template, 'miss-line-removed', {
        severity: expected[0]!.severity,
        title: expected[0]!.title,
      }),
      // Near-miss: different severity with same title and line
      buildFinding(template, 'miss-severity', {
        severity: 'medium',
        title: expected[0]!.title,
        line: expected[0]!.line,
      }),
    ];
    const decisions = findings.map((finding, i) =>
      finding.id === 'dup-delim' ? true : i % 2 === 0,
    );
    const result = buildResult(baseResult, findings, decisions);
    const publication = composeConsolidatedReview(result);
    const reference = referenceMatch(
      input.expected,
      findings,
      blockingMap(result),
      result.workflowState.blocking,
      publication.review.comments.length,
    );
    expect(reference).not.toBe('conflict');
    const actual = scoreEvaluationCase(input, result, publication, 11);
    expectCountsMatch(actual, reference as ExpectedCounts, input, result, publication, 11);
  });

  it('handles missing lines, clean cases, repeated misses, and conflicting blocking choices', () => {
    const template = baseResult.findings[0]!;

    // 1. Clean case with no findings
    const cleanInput = makeCase('clean-empty', cleanPath, cleanSource, []);
    const cleanPub = composeConsolidatedReview(cleanBaseResult);
    const cleanRef = referenceMatch(
      [],
      cleanBaseResult.findings,
      blockingMap(cleanBaseResult),
      cleanBaseResult.workflowState.blocking,
      cleanPub.review.comments.length,
    );
    expectCountsMatch(
      scoreEvaluationCase(cleanInput, cleanBaseResult, cleanPub, 3),
      cleanRef as ExpectedCounts,
      cleanInput,
      cleanBaseResult,
      cleanPub,
      3,
    );

    // 2. Clean case with repeated unmatched misses and mixed blocking choices
    const repeatedMisses = [
      buildFinding(template, 'miss-a', { severity: 'blocker', title: 'Repeated miss', line: 1 }),
      buildFinding(template, 'miss-b', { severity: 'blocker', title: 'Repeated miss', line: 1 }),
      buildFinding(template, 'miss-c', { severity: 'high', title: 'Repeated no-line miss' }),
      buildFinding(template, 'miss-d', { severity: 'high', title: 'Repeated no-line miss' }),
    ];
    const cleanMissResult = buildResult(baseResult, repeatedMisses, [true, false, false, true], {
      blockingWorkflow: true,
    });
    const cleanMissPub = composeConsolidatedReview(cleanMissResult);
    const cleanMissInput = makeCase('clean-repeated-misses', basePath, baseSource, []);
    const cleanMissRef = referenceMatch(
      [],
      repeatedMisses,
      blockingMap(cleanMissResult),
      cleanMissResult.workflowState.blocking,
      cleanMissPub.review.comments.length,
    );
    expectCountsMatch(
      scoreEvaluationCase(cleanMissInput, cleanMissResult, cleanMissPub, 5),
      cleanMissRef as ExpectedCounts,
      cleanMissInput,
      cleanMissResult,
      cleanMissPub,
      5,
    );

    // 3. Expected missing-line label matched twice with conflicting blocking choices must throw
    const noLineExpected: ExpectedLabel[] = [
      { file: basePath, severity: 'high', title: 'Missing line label' },
    ];
    const conflictFindings = [
      buildFinding(template, 'c-1', { severity: 'high', title: 'Missing line label' }),
      buildFinding(template, 'c-2', { severity: 'high', title: 'Missing line label' }),
    ];
    const conflictResult = buildResult(baseResult, conflictFindings, [true, false]);
    const conflictPub = composeConsolidatedReview(conflictResult);
    const conflictInput = makeCase('conflict-no-line', basePath, baseSource, noLineExpected);
    expect(
      referenceMatch(
        conflictInput.expected,
        conflictFindings,
        blockingMap(conflictResult),
        conflictResult.workflowState.blocking,
        conflictPub.review.comments.length,
      ),
    ).toBe('conflict');
    expect(() => scoreEvaluationCase(conflictInput, conflictResult, conflictPub, 4)).toThrow(
      EvaluationScoreError,
    );

    // 4. Duplicate expected labels (including missing-line duplicates) must still throw
    const duplicateExpectedInput = makeCase('dup-expected', basePath, baseSource, [
      { file: basePath, severity: 'medium', title: 'Same no-line label' },
      { file: basePath, severity: 'medium', title: 'Same no-line label' },
    ]);
    expect(() =>
      scoreEvaluationCase(duplicateExpectedInput, cleanMissResult, cleanMissPub, 4),
    ).toThrow(EvaluationScoreError);
  });

  it('matches the oracle on a deterministic realistic large batch within document limits', () => {
    const template = baseResult.findings[0]!;
    const rng = seededRandom(0xc0ffee42);

    const expected: ExpectedLabel[] = [];
    for (let i = 0; i < 45; i++) {
      expected.push({
        file: basePath,
        severity: i % 3 === 0 ? 'blocker' : i % 3 === 1 ? 'high' : 'medium',
        title: `L${i}`,
        ...(i % 4 === 0 ? {} : { line: (i % 20) + 1 }),
      });
    }

    const findings: Finding[] = [];
    const decisions: boolean[] = [];
    let nextId = 0;

    // Exact matches (with occasional duplicate actual findings sharing the same blocking decision)
    for (let i = 0; i < 30; i++) {
      const label = expected[i]!;
      const blocking = i % 2 === 0;
      findings.push(
        buildFinding(template, `f${nextId++}`, {
          severity: label.severity,
          title: label.title,
          line: label.line,
        }),
      );
      decisions.push(blocking);
      if (i % 5 === 0) {
        findings.push(
          buildFinding(template, `f${nextId++}`, {
            severity: label.severity,
            title: label.title,
            line: label.line,
          }),
        );
        decisions.push(blocking);
      }
    }

    // Repeated misses and line/severity mismatches
    for (let i = 0; i < 18; i++) {
      const title = i < 6 ? 'M' : `U${i}`;
      findings.push(
        buildFinding(template, `f${nextId++}`, {
          severity: i % 2 === 0 ? 'blocker' : 'medium',
          title,
          line: (i % 7) + 1,
        }),
      );
      decisions.push(i % 3 === 0);
    }

    const order = shuffled(
      findings.map((finding, index) => ({ finding, blocking: decisions[index]! })),
      rng,
    );
    const orderedExpected = shuffled(expected, rng);
    const input = makeCase('large-batch', basePath, baseSource, orderedExpected);
    const result = buildResult(
      baseResult,
      order.map((entry) => entry.finding),
      order.map((entry) => entry.blocking),
      { reverseEvaluations: true },
    );
    const publication = composeConsolidatedReview(result);

    // Ensure the fixture stays within the canonical 128 KiB evaluation document limit.
    expect(() => evaluationDocumentDigest({ result, publication })).not.toThrow();

    const reference = referenceMatch(
      input.expected,
      result.findings,
      blockingMap(result),
      result.workflowState.blocking,
      publication.review.comments.length,
    );
    expect(reference).not.toBe('conflict');
    const actual = scoreEvaluationCase(input, result, publication, 25);
    expectCountsMatch(actual, reference as ExpectedCounts, input, result, publication, 25);
  });

  it('preserves pooled precision, blocking precision, recall and false-block rate in aggregateEvaluationScores', () => {
    const template = baseResult.findings[0]!;
    const caseResults: EvaluationCaseResult[] = [];
    const expectedTotals = {
      tp: 0,
      fp: 0,
      fn: 0,
      btp: 0,
      bfp: 0,
      cleanCases: 0,
      falseBlocks: 0,
      inlineComments: 0,
      elapsedMs: 0,
    };

    const scenarios: Array<{
      id: string;
      expected: ExpectedLabel[];
      findings: Array<{
        severity: 'blocker' | 'high' | 'medium';
        title: string;
        line?: number;
        blocking: boolean;
      }>;
      elapsedMs: number;
    }> = [
      {
        id: 'pool-a',
        expected: [
          { file: basePath, severity: 'blocker', title: 'Issue, one', line: 1 },
          { file: basePath, severity: 'high', title: 'Issue two' },
        ],
        findings: [
          { severity: 'blocker', title: 'Issue, one', line: 1, blocking: true },
          { severity: 'blocker', title: 'Issue, one', line: 1, blocking: true },
          { severity: 'medium', title: 'Noise', line: 5, blocking: false },
        ],
        elapsedMs: 10,
      },
      {
        id: 'pool-b',
        expected: [{ file: basePath, severity: 'medium', title: 'Only miss', line: 2 }],
        findings: [{ severity: 'high', title: 'False alarm', line: 3, blocking: true }],
        elapsedMs: 20,
      },
      {
        id: 'pool-c-clean-blocked',
        expected: [],
        findings: [{ severity: 'blocker', title: 'Clean false block', line: 1, blocking: true }],
        elapsedMs: 30,
      },
      {
        id: 'pool-d-clean-pass',
        expected: [],
        findings: [],
        elapsedMs: 40,
      },
    ];

    for (const scenario of scenarios) {
      const input = makeCase(scenario.id, basePath, baseSource, scenario.expected);
      const findings = scenario.findings.map((spec, idx) =>
        buildFinding(template, `${scenario.id}-f${idx}`, spec),
      );
      const result = buildResult(
        baseResult,
        findings,
        scenario.findings.map((spec) => spec.blocking),
        { blockingWorkflow: scenario.findings.some((spec) => spec.blocking) },
      );
      const publication = composeConsolidatedReview(result);
      const ref = referenceMatch(
        input.expected,
        findings,
        blockingMap(result),
        result.workflowState.blocking,
        publication.review.comments.length,
      ) as ExpectedCounts;

      expectedTotals.tp += ref.truePositives;
      expectedTotals.fp += ref.falsePositives;
      expectedTotals.fn += ref.falseNegatives;
      expectedTotals.btp += ref.blockingTruePositives;
      expectedTotals.bfp += ref.blockingFalsePositives;
      expectedTotals.cleanCases += ref.clean ? 1 : 0;
      expectedTotals.falseBlocks += ref.falseBlock ? 1 : 0;
      expectedTotals.inlineComments += ref.inlineComments;
      expectedTotals.elapsedMs += scenario.elapsedMs;

      const scored = scoreEvaluationCase(input, result, publication, scenario.elapsedMs);
      expectCountsMatch(scored, ref, input, result, publication, scenario.elapsedMs);
      caseResults.push(scored);
    }

    const aggregate = aggregateEvaluationScores(caseResults);
    expect(aggregate.truePositives).toBe(expectedTotals.tp);
    expect(aggregate.falsePositives).toBe(expectedTotals.fp);
    expect(aggregate.falseNegatives).toBe(expectedTotals.fn);
    expect(aggregate.blockingTruePositives).toBe(expectedTotals.btp);
    expect(aggregate.blockingFalsePositives).toBe(expectedTotals.bfp);
    expect(aggregate.precision).toBe(expectedTotals.tp / (expectedTotals.tp + expectedTotals.fp));
    expect(aggregate.recall).toBe(expectedTotals.tp / (expectedTotals.tp + expectedTotals.fn));
    expect(aggregate.blockingPrecision).toBe(
      expectedTotals.btp / (expectedTotals.btp + expectedTotals.bfp),
    );
    expect(aggregate.cleanCases).toBe(expectedTotals.cleanCases);
    expect(aggregate.falseBlocks).toBe(expectedTotals.falseBlocks);
    expect(aggregate.falseBlockRate).toBe(expectedTotals.falseBlocks / expectedTotals.cleanCases);
    expect(aggregate.inlineCommentsPerPr).toBe(expectedTotals.inlineComments / scenarios.length);
    expect(aggregate.meanLatencyMs).toBe(expectedTotals.elapsedMs / scenarios.length);
  });
});
