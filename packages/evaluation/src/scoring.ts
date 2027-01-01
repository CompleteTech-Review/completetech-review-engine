import { FindingSchema } from '@ctr/core';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationMetrics,
} from '@ctr/db';
import type { DryRunPayload, MockReviewResult } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCase } from './corpus.js';

export class EvaluationScoreError extends Error {
  constructor() {
    super('Evaluation score invalid_result');
    this.name = 'EvaluationScoreError';
  }
}

function invalid(): never {
  throw new EvaluationScoreError();
}

function integer(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
  );
}

/** Exact synthetic-label agreement; this does not infer semantic equivalence from free text. */
export function scoreEvaluationCase(
  input: LoadedEvaluationCase,
  result: MockReviewResult,
  publication: DryRunPayload,
  elapsedMs: number,
): EvaluationCaseResult {
  let resultDigest: string;
  try {
    // Copy-safe canonical hashing rejects accessors/hooks and bounds the admitted result.
    resultDigest = evaluationDocumentDigest({ result, publication });
  } catch {
    invalid();
  }
  if (!Array.isArray(input.expected) || input.expected.length > 1000) invalid();
  const expectedIdentities = new Set<string>();
  for (const expected of input.expected) {
    if (
      expected.file !== input.path ||
      !['blocker', 'high', 'medium'].includes(expected.severity) ||
      typeof expected.title !== 'string' ||
      !expected.title ||
      expected.title.length > 200 ||
      (expected.line !== undefined && (!integer(expected.line) || expected.line < 1))
    )
      invalid();
    const identity = JSON.stringify([
      expected.file,
      expected.severity,
      expected.title,
      expected.line ?? null,
    ]);
    if (expectedIdentities.has(identity)) invalid();
    expectedIdentities.add(identity);
  }
  if (
    !Number.isFinite(elapsedMs) ||
    elapsedMs < 0 ||
    elapsedMs > 120_000 ||
    result.execution?.status !== 'completed' ||
    result.execution.agent?.key !== 'mock-reviewer' ||
    result.execution.agent.version !== '1.0.0' ||
    !['approved', 'approved_with_notes', 'changes_requested'].includes(
      result.workflowState?.state,
    ) ||
    result.workflowState.requiresHuman ||
    !['blocking', 'non_blocking'].includes(result.decision?.outcome) ||
    result.decision.blocking !== (result.decision.outcome === 'blocking') ||
    result.workflowState.blocking !== (result.workflowState.state === 'changes_requested') ||
    result.decision.blocking !== result.workflowState.blocking ||
    result.headSha !== evaluationHeadSha(input.headDigest) ||
    result.repository !== input.repository ||
    !Number.isSafeInteger(result.pullRequestNumber) ||
    result.pullRequestNumber < 1 ||
    !Array.isArray(result.findings) ||
    result.findings.length > 10000 ||
    !Array.isArray(result.decision.evaluations) ||
    result.decision.evaluations.length > 10000 ||
    !integer(result.execution.usage?.inputTokens) ||
    !integer(result.execution.usage.outputTokens) ||
    publication.dryRun !== true ||
    publication.headSha !== result.headSha ||
    publication.runId !== result.runId ||
    publication.repository !== result.repository ||
    publication.pullRequestNumber !== result.pullRequestNumber ||
    publication.review?.commit_id !== result.headSha ||
    publication.check?.head_sha !== result.headSha ||
    publication.check.status !== 'completed' ||
    publication.check.conclusion !== (result.workflowState.blocking ? 'failure' : 'success') ||
    publication.summary?.runId !== result.runId ||
    publication.summary.headSha !== result.headSha ||
    publication.summary.workflowState !== result.workflowState.state ||
    publication.summary.completion !== 'complete' ||
    publication.summary.requiresHuman ||
    publication.summary.blocking !== result.workflowState.blocking ||
    !Array.isArray(publication.review.comments) ||
    publication.review.comments.length > result.findings.length ||
    publication.summary.findings?.total !== result.findings.length ||
    publication.summary.findings.inline !== publication.review.comments.length ||
    !Array.isArray(publication.writes) ||
    publication.writes.length !== 0
  )
    invalid();

  const evaluations = new Map<string, boolean>();
  const ids = new Set(result.findings.map((finding) => finding.id));
  for (const evaluation of result.decision.evaluations) {
    if (
      !ids.has(evaluation.findingId) ||
      typeof evaluation.blocking !== 'boolean' ||
      (evaluations.has(evaluation.findingId) &&
        evaluations.get(evaluation.findingId) !== evaluation.blocking)
    )
      invalid();
    evaluations.set(evaluation.findingId, evaluation.blocking);
  }
  const identityOf = (file: string, severity: string, title: string, line: number | undefined) =>
    JSON.stringify([file, severity, title, line ?? null]);
  const validatedFindings = result.findings.map((value) => {
    const parsed = FindingSchema.safeParse(value);
    if (!parsed.success) invalid();
    const finding = parsed.data;
    if (
      finding.headSha !== result.headSha ||
      finding.agentId !== 'mock-reviewer' ||
      finding.status !== 'open' ||
      !evaluations.has(finding.id)
    )
      invalid();
    return finding;
  });
  const blockingChoices = new Map<string, boolean[]>();
  for (const finding of validatedFindings) {
    const identity = identityOf(finding.file, finding.severity, finding.title, finding.line);
    if (!expectedIdentities.has(identity)) continue;
    const choices = blockingChoices.get(identity) ?? [];
    choices.push(evaluations.get(finding.id)!);
    blockingChoices.set(identity, choices);
  }
  for (const choices of blockingChoices.values()) {
    if (choices.length > 1 && new Set(choices).size > 1) invalid();
  }

  const unmatched = new Set(input.expected.map((_, index) => index));
  let truePositives = 0;
  let falsePositives = 0;
  let blockingTruePositives = 0;
  let blockingFalsePositives = 0;
  for (const finding of validatedFindings) {
    const match = [...unmatched].find((index) => {
      const expected = input.expected[index]!;
      return (
        expected.file === finding.file &&
        expected.severity === finding.severity &&
        expected.title === finding.title &&
        expected.line === finding.line
      );
    });
    if (match === undefined) {
      falsePositives++;
      if (evaluations.get(finding.id)) blockingFalsePositives++;
    } else {
      unmatched.delete(match);
      truePositives++;
      if (evaluations.get(finding.id)) blockingTruePositives++;
    }
  }
  return Object.freeze({
    caseId: input.id,
    caseDigest: input.caseDigest,
    headDigest: input.headDigest,
    resultDigest,
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives: unmatched.size,
    blockingTruePositives,
    blockingFalsePositives,
    expectedFindings: input.expected.length,
    actualFindings: result.findings.length,
    clean: input.expected.length === 0,
    falseBlock: input.expected.length === 0 && result.workflowState.blocking,
    inlineComments: publication.review.comments.length,
    elapsedMs,
    inputTokens: result.execution.usage.inputTokens,
    outputTokens: result.execution.usage.outputTokens,
  });
}

/** A partial, failed or cancelled run has no completed quality aggregate. */
export function aggregateEvaluationScores(
  results: readonly EvaluationCaseResult[],
): EvaluationMetrics {
  const length = results.length;
  if (!length || length > 32) invalid();
  type Snapshot = Pick<
    EvaluationCaseResult,
    | 'caseId'
    | 'status'
    | 'truePositives'
    | 'falsePositives'
    | 'falseNegatives'
    | 'blockingTruePositives'
    | 'blockingFalsePositives'
    | 'expectedFindings'
    | 'actualFindings'
    | 'clean'
    | 'falseBlock'
    | 'inlineComments'
    | 'elapsedMs'
    | 'inputTokens'
    | 'outputTokens'
  >;
  const snapshots: Snapshot[] = [];
  const numericKeys = [
    'truePositives',
    'falsePositives',
    'falseNegatives',
    'blockingTruePositives',
    'blockingFalsePositives',
    'expectedFindings',
    'actualFindings',
    'inlineComments',
    'inputTokens',
    'outputTokens',
  ] as const;
  const caseIds = new Set<string>();
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let blockingTruePositives = 0;
  let blockingFalsePositives = 0;
  let cleanCases = 0;
  let falseBlocks = 0;
  let inlineComments = 0;
  let elapsedMs = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  for (let index = 0; index < length; index++) {
    if (!Object.hasOwn(results, index)) invalid();
    const value = results[index];
    if (!value || typeof value !== 'object') invalid();
    // Read each observed field once. Validation and all arithmetic below use this owned copy.
    const result: Snapshot = {
      caseId: value.caseId,
      status: value.status,
      truePositives: value.truePositives,
      falsePositives: value.falsePositives,
      falseNegatives: value.falseNegatives,
      blockingTruePositives: value.blockingTruePositives,
      blockingFalsePositives: value.blockingFalsePositives,
      expectedFindings: value.expectedFindings,
      actualFindings: value.actualFindings,
      clean: value.clean,
      falseBlock: value.falseBlock,
      inlineComments: value.inlineComments,
      elapsedMs: value.elapsedMs,
      inputTokens: value.inputTokens,
      outputTokens: value.outputTokens,
    };
    snapshots.push(result);
    if (caseIds.has(result.caseId)) invalid();
    caseIds.add(result.caseId);
    if (
      result.status !== 'completed' ||
      !numericKeys.every((key) => integer(result[key])) ||
      !Number.isFinite(result.elapsedMs) ||
      result.elapsedMs < 0 ||
      result.elapsedMs > 120000 ||
      result.truePositives + result.falseNegatives !== result.expectedFindings ||
      result.truePositives + result.falsePositives !== result.actualFindings ||
      result.blockingTruePositives > result.truePositives ||
      result.blockingFalsePositives > result.falsePositives ||
      result.clean !== (result.expectedFindings === 0) ||
      (result.falseBlock && !result.clean) ||
      typeof result.falseBlock !== 'boolean' ||
      result.inlineComments > result.actualFindings
    )
      invalid();
    truePositives += result.truePositives;
    falsePositives += result.falsePositives;
    falseNegatives += result.falseNegatives;
    blockingTruePositives += result.blockingTruePositives;
    blockingFalsePositives += result.blockingFalsePositives;
    cleanCases += Number(result.clean);
    falseBlocks += Number(result.falseBlock);
    inlineComments += result.inlineComments;
    elapsedMs += result.elapsedMs;
    inputTokens += result.inputTokens;
    outputTokens += result.outputTokens;
  }
  return Object.freeze({
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : null,
    blockingTruePositives,
    blockingFalsePositives,
    blockingPrecision:
      blockingTruePositives + blockingFalsePositives
        ? blockingTruePositives / (blockingTruePositives + blockingFalsePositives)
        : null,
    cleanCases,
    falseBlocks,
    falseBlockRate: cleanCases ? falseBlocks / cleanCases : null,
    inlineCommentsPerPr: inlineComments / snapshots.length,
    meanLatencyMs: elapsedMs / snapshots.length,
    inputTokens,
    outputTokens,
    cost: null,
    costStatus: 'not_measured',
  });
}
