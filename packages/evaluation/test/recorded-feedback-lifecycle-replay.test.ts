import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FindingLifecycle } from '@ctr/core';
import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import { composeConsolidatedReview, runMockReview, type DryRunPayload } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { replayRecordedEvaluation, type RecordedEvaluationOutput } from '../src/recorded-replay.js';
import { aggregateEvaluationScores, scoreEvaluationCase } from '../src/scoring.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;

type SnapshotId = 'before-feedback' | 'after-dismissal' | 'after-reopening';

interface SnapshotBundle {
  readonly id: SnapshotId;
  readonly corpusCase: LoadedEvaluationCase;
  readonly record: RecordedEvaluationOutput;
  readonly firstFindingId: string;
  readonly secondFindingId: string;
}

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const REPOSITORY = 'synthetic/synthetic-review-example' as const;
const FIRST_PATH = 'src/first.ts';
const SECOND_PATH = 'src/second.ts';
const EVAL_SNIPPET = 'export const value = eval(input);\n';
const TEST_SNIPPET = 'export const syntheticTest = true;\n';
const DISMISS_OFFSET_MS = 60_000;
const REOPEN_OFFSET_MS = 120_000;

const CONFIGURATION: RecordedEvaluationConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'mock-reviewer',
  agentVersion: '1.0.0',
  preset: 'feedback-lifecycle-replay',
  presetVersion: 'v1',
  model: 'synthetic-mock',
  modelVersion: 'v1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function makeCorpus(id: string, cases: readonly LoadedEvaluationCase[]): LoadedEvaluationCorpus {
  return {
    id,
    revision: 'v1',
    cases: [...cases],
    provenance: {
      id,
      revision: 'v1',
      format: 'companion-v1+exact-matchers/v1',
      manifestDigest: sha256(`manifest:${id}:${cases.map((c) => c.caseDigest).join(',')}`),
      cases: cases.map((item) => ({
        id: item.id,
        caseDigest: item.caseDigest,
        baseDigest: item.baseDigest,
        headDigest: item.headDigest,
        diffDigest: item.diffDigest,
        expectedFindings: item.expected.length,
      })),
    },
  };
}

function bindRecord(
  record: RecordedEvaluationOutput,
  corpus: LoadedEvaluationCorpus,
): RecordedEvaluationOutput {
  return {
    ...record,
    corpusDigest: evaluationDocumentDigest(corpus.provenance),
    configurationDigest: evaluationDocumentDigest(CONFIGURATION),
  };
}

function transitionShape(lifecycle: FindingLifecycle) {
  return lifecycle.events.map((event) => ({
    epoch: event.epoch,
    fromState: event.fromState,
    toState: event.toState,
    actorType: event.actorType,
    actorId: event.actorId,
    reason: event.reason,
  }));
}

function lifecycleByFindingId(
  record: RecordedEvaluationOutput,
  findingId: string,
): FindingLifecycle {
  const lifecycle = record.result.lifecycles.find((entry) => entry.findingId === findingId);
  if (!lifecycle) throw new Error(`Missing lifecycle for ${findingId}`);
  return lifecycle;
}

function makeCase(id: SnapshotId): LoadedEvaluationCase {
  return {
    id,
    caseDigest: sha256(`case:${id}`),
    baseDigest: sha256(`base:${id}`),
    headDigest: sha256(`head:${id}`),
    diffDigest: sha256(`diff:${id}`),
    repository: REPOSITORY,
    path: FIRST_PATH,
    headContent: EVAL_SNIPPET,
    expected: [
      {
        file: FIRST_PATH,
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  };
}

function syntheticFiles() {
  return [
    { path: FIRST_PATH, content: EVAL_SNIPPET },
    { path: 'src/first.test.ts', content: TEST_SNIPPET },
    { path: SECOND_PATH, content: EVAL_SNIPPET },
    { path: 'src/second.test.ts', content: TEST_SNIPPET },
  ];
}

async function buildSnapshot(
  id: SnapshotId,
  pullRequestNumber: number,
  buildFeedback: (
    firstFindingId: string,
    baseMs: number,
  ) => Parameters<typeof runMockReview>[0]['feedbackSignals'],
): Promise<SnapshotBundle> {
  const corpusCase = makeCase(id);
  const headSha = evaluationHeadSha(corpusCase.headDigest);
  const baseInput = {
    tenantId: TENANT_ID,
    repository: REPOSITORY,
    pullRequestNumber,
    headSha,
    files: syntheticFiles(),
  };

  // Discover the deterministic finding IDs from an independent baseline run.
  const initial = await runMockReview(baseInput);
  const firstFinding = initial.findings.find((finding) => finding.file === FIRST_PATH);
  const secondFinding = initial.findings.find((finding) => finding.file === SECOND_PATH);
  if (!firstFinding || !secondFinding) {
    throw new Error('Expected two synthetic eval findings');
  }
  const initialLifecycle = initial.lifecycles.find((entry) => entry.findingId === firstFinding.id);
  const baseMs = Date.parse(initialLifecycle?.events[0]?.occurredAt ?? '');
  if (!Number.isFinite(baseMs)) {
    throw new Error('Expected valid initial lifecycle timestamp');
  }

  const feedbackSignals = buildFeedback(firstFinding.id, baseMs);
  const result = feedbackSignals ? await runMockReview({ ...baseInput, feedbackSignals }) : initial;
  const publication = composeConsolidatedReview(result);
  const singleCorpus = makeCorpus(`single-${id}`, [corpusCase]);
  const record: RecordedEvaluationOutput = {
    caseId: corpusCase.id,
    caseDigest: corpusCase.caseDigest,
    headDigest: corpusCase.headDigest,
    corpusDigest: evaluationDocumentDigest(singleCorpus.provenance),
    configurationDigest: evaluationDocumentDigest(CONFIGURATION),
    result,
    publication,
    elapsedMs: 5,
  };

  return {
    id,
    corpusCase,
    record,
    firstFindingId: firstFinding.id,
    secondFindingId: secondFinding.id,
  };
}

function withPlannedEvents(
  record: RecordedEvaluationOutput,
  lifecycleEvents: DryRunPayload['lifecycleEvents'],
): RecordedEvaluationOutput {
  return {
    ...record,
    publication: {
      ...record.publication,
      lifecycleEvents,
    },
  };
}

function replayBatch(
  corpusId: string,
  cases: readonly LoadedEvaluationCase[],
  records: readonly RecordedEvaluationOutput[],
) {
  const corpus = makeCorpus(corpusId, cases);
  return replayRecordedEvaluation(
    corpus,
    CONFIGURATION,
    records.map((record) => bindRecord(record, corpus)),
  );
}

let beforeFeedback: SnapshotBundle;
let afterDismissal: SnapshotBundle;
let afterReopening: SnapshotBundle;

beforeAll(async () => {
  beforeFeedback = await buildSnapshot('before-feedback', 1, () => undefined);
  afterDismissal = await buildSnapshot('after-dismissal', 2, (firstFindingId, baseMs) => [
    {
      findingId: firstFindingId,
      signal: 'dismiss',
      actorType: 'user',
      actorId: 'reviewer-1',
      reason: 'Dismissed in synthetic replay.',
      occurredAt: new Date(baseMs + DISMISS_OFFSET_MS).toISOString(),
    },
  ]);
  afterReopening = await buildSnapshot('after-reopening', 3, (firstFindingId, baseMs) => [
    {
      findingId: firstFindingId,
      signal: 'dismiss',
      actorType: 'user',
      actorId: 'reviewer-1',
      reason: 'Dismissed in synthetic replay.',
      occurredAt: new Date(baseMs + DISMISS_OFFSET_MS).toISOString(),
    },
    {
      findingId: firstFindingId,
      signal: 'reopen',
      actorType: 'user',
      actorId: 'reviewer-1',
      reason: 'Reopened in synthetic replay.',
      occurredAt: new Date(baseMs + REOPEN_OFFSET_MS).toISOString(),
    },
  ]);
});

describe('recorded feedback lifecycle replay', () => {
  it('records distinct lifecycle states for the changed finding while keeping the second finding unchanged', () => {
    const beforeFirst = lifecycleByFindingId(beforeFeedback.record, beforeFeedback.firstFindingId);
    const dismissedFirst = lifecycleByFindingId(
      afterDismissal.record,
      afterDismissal.firstFindingId,
    );
    const reopenedFirst = lifecycleByFindingId(
      afterReopening.record,
      afterReopening.firstFindingId,
    );

    expect(beforeFirst).toMatchObject({ state: 'confirmed', epoch: 1 });
    expect(transitionShape(beforeFirst)).toEqual([
      {
        epoch: 1,
        fromState: null,
        toState: 'detected',
        actorType: 'agent',
        actorId: 'mock-reviewer',
        reason: undefined,
      },
      {
        epoch: 1,
        fromState: 'detected',
        toState: 'verification',
        actorType: 'agent',
        actorId: 'mock-reviewer',
        reason: 'Evidence evaluated.',
      },
      {
        epoch: 1,
        fromState: 'verification',
        toState: 'confirmed',
        actorType: 'agent',
        actorId: 'policy',
        reason: 'Evidence-backed finding.',
      },
    ]);

    expect(dismissedFirst).toMatchObject({ state: 'rejected', epoch: 1 });
    expect(transitionShape(dismissedFirst).slice(3)).toEqual([
      {
        epoch: 1,
        fromState: 'confirmed',
        toState: 'disputed',
        actorType: 'user',
        actorId: 'reviewer-1',
        reason: 'Dismissed in synthetic replay.',
      },
      {
        epoch: 1,
        fromState: 'disputed',
        toState: 'rejected',
        actorType: 'user',
        actorId: 'reviewer-1',
        reason: 'Dismissed in synthetic replay.',
      },
    ]);

    expect(reopenedFirst).toMatchObject({ state: 'detected', epoch: 2 });
    expect(transitionShape(reopenedFirst).slice(5)).toEqual([
      {
        epoch: 2,
        fromState: null,
        toState: 'detected',
        actorType: 'user',
        actorId: 'reviewer-1',
        reason: 'Reopened in synthetic replay.',
      },
    ]);

    const secondSnapshots = [beforeFeedback, afterDismissal, afterReopening].map((bundle) =>
      lifecycleByFindingId(bundle.record, bundle.secondFindingId),
    );
    const baselineSecond = transitionShape(secondSnapshots[0]!);
    for (const lifecycle of secondSnapshots) {
      expect(lifecycle).toMatchObject({ state: 'confirmed', epoch: 1 });
      expect(transitionShape(lifecycle)).toEqual(baselineSecond);
    }

    expect(
      beforeFeedback.record.publication.lifecycleEvents.map((e) => [e.findingId, e.epoch]),
    ).toEqual([
      [beforeFeedback.firstFindingId, 1],
      [beforeFeedback.secondFindingId, 1],
    ]);
    expect(
      afterDismissal.record.publication.lifecycleEvents.map((e) => [e.findingId, e.epoch]),
    ).toEqual([[afterDismissal.secondFindingId, 1]]);
    expect(
      afterReopening.record.publication.lifecycleEvents.map((e) => [e.findingId, e.epoch]),
    ).toEqual([[afterReopening.secondFindingId, 1]]);
  });

  it('scores each valid snapshot against its own labels and matches direct scoring', () => {
    for (const bundle of [beforeFeedback, afterDismissal, afterReopening]) {
      const replayed = replayBatch(`single-${bundle.id}`, [bundle.corpusCase], [bundle.record]);
      const directResult = scoreEvaluationCase(
        bundle.corpusCase,
        bundle.record.result,
        bundle.record.publication,
        bundle.record.elapsedMs,
      );
      const directOutcome = {
        status: 'completed' as const,
        metrics: aggregateEvaluationScores([directResult]),
      };

      expect(replayed.results).toEqual([directResult]);
      expect(replayed.outcome).toEqual(directOutcome);
      expect(replayed.results[0]).toMatchObject({
        caseId: bundle.id,
        truePositives: 1,
        falsePositives: 1,
        falseNegatives: 0,
        blockingTruePositives: 1,
        blockingFalsePositives: 1,
        expectedFindings: 1,
        actualFindings: 2,
      });
    }
  });

  it('matches direct scoring across the three-snapshot batch', () => {
    const bundles = [beforeFeedback, afterDismissal, afterReopening];
    const replayed = replayBatch(
      'feedback-sequence-batch',
      bundles.map((bundle) => bundle.corpusCase),
      bundles.map((bundle) => bundle.record),
    );
    const directResults = bundles.map((bundle) =>
      scoreEvaluationCase(
        bundle.corpusCase,
        bundle.record.result,
        bundle.record.publication,
        bundle.record.elapsedMs,
      ),
    );
    const orderedDirectResults = directResults.toSorted((a, b) =>
      a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
    );

    expect(replayed.results).toEqual(directResults);
    expect(replayed.outcome).toEqual({
      status: 'completed',
      metrics: aggregateEvaluationScores(orderedDirectResults),
    });
  });

  it('rejects a stale planned publication epoch while keeping counts and head unchanged', () => {
    const planned = beforeFeedback.record.publication.lifecycleEvents;
    const staleRecord = withPlannedEvents(beforeFeedback.record, [
      { ...planned[0]!, epoch: 2 },
      planned[1]!,
    ]);

    expect(staleRecord.publication.lifecycleEvents).toHaveLength(planned.length);
    expect(staleRecord.result.findings).toHaveLength(beforeFeedback.record.result.findings.length);
    expect(staleRecord.headDigest).toBe(beforeFeedback.record.headDigest);
    expect(staleRecord.result.headSha).toBe(beforeFeedback.record.result.headSha);

    expect(() =>
      replayBatch('stale-planned-epoch-single', [beforeFeedback.corpusCase], [staleRecord]),
    ).toThrow('Recorded evaluation invalid input');

    expect(() =>
      replayBatch(
        'stale-planned-epoch-last',
        [afterDismissal.corpusCase, afterReopening.corpusCase, beforeFeedback.corpusCase],
        [afterDismissal.record, afterReopening.record, staleRecord],
      ),
    ).toThrow('Recorded evaluation invalid input');
  });

  it('rejects a stale epoch on a reopened lifecycle event when the affected case is last', () => {
    const tamperedLifecycles = afterReopening.record.result.lifecycles.map((lifecycle) => {
      if (lifecycle.findingId !== afterReopening.firstFindingId) return lifecycle;
      return {
        ...lifecycle,
        events: lifecycle.events.map((event, index) =>
          index === lifecycle.events.length - 1 ? { ...event, epoch: 1 } : event,
        ),
      };
    });
    const staleReopen: RecordedEvaluationOutput = {
      ...afterReopening.record,
      result: {
        ...afterReopening.record.result,
        lifecycles: tamperedLifecycles,
      },
    };

    expect(staleReopen.publication.lifecycleEvents).toHaveLength(
      afterReopening.record.publication.lifecycleEvents.length,
    );
    expect(staleReopen.result.findings).toHaveLength(afterReopening.record.result.findings.length);
    expect(staleReopen.headDigest).toBe(afterReopening.record.headDigest);
    expect(staleReopen.result.headSha).toBe(afterReopening.record.result.headSha);

    expect(() =>
      replayBatch(
        'stale-reopen-epoch-last',
        [beforeFeedback.corpusCase, afterDismissal.corpusCase, afterReopening.corpusCase],
        [beforeFeedback.record, afterDismissal.record, staleReopen],
      ),
    ).toThrow('Recorded evaluation invalid input');
  });

  it('rejects duplicating one confirmed finding planned event in place of another', () => {
    const planned = beforeFeedback.record.publication.lifecycleEvents;
    const secondEvent = planned.find((event) => event.findingId === beforeFeedback.secondFindingId);
    if (!secondEvent) throw new Error('Expected second confirmed finding planned event');

    const duplicatedRecord = withPlannedEvents(beforeFeedback.record, [
      { ...secondEvent },
      { ...secondEvent },
    ]);

    expect(duplicatedRecord.publication.lifecycleEvents).toHaveLength(planned.length);
    expect(duplicatedRecord.result.findings).toHaveLength(
      beforeFeedback.record.result.findings.length,
    );
    expect(duplicatedRecord.headDigest).toBe(beforeFeedback.record.headDigest);
    expect(duplicatedRecord.result.headSha).toBe(beforeFeedback.record.result.headSha);

    expect(() =>
      replayBatch('duplicate-planned-single', [beforeFeedback.corpusCase], [duplicatedRecord]),
    ).toThrow('Recorded evaluation invalid input');

    expect(() =>
      replayBatch(
        'duplicate-planned-last',
        [afterDismissal.corpusCase, afterReopening.corpusCase, beforeFeedback.corpusCase],
        [afterDismissal.record, afterReopening.record, duplicatedRecord],
      ),
    ).toThrow('Recorded evaluation invalid input');
  });

  it('rejects substituting a reopened finding planned event in place of the confirmed finding', () => {
    const planned = afterReopening.record.publication.lifecycleEvents;
    const substitutedRecord = withPlannedEvents(afterReopening.record, [
      {
        ...planned[0]!,
        findingId: afterReopening.firstFindingId,
        epoch: 2,
      },
    ]);

    expect(substitutedRecord.publication.lifecycleEvents).toHaveLength(planned.length);
    expect(substitutedRecord.result.findings).toHaveLength(
      afterReopening.record.result.findings.length,
    );
    expect(substitutedRecord.headDigest).toBe(afterReopening.record.headDigest);
    expect(substitutedRecord.result.headSha).toBe(afterReopening.record.result.headSha);

    expect(() =>
      replayBatch(
        'substituted-reopened-planned-last',
        [beforeFeedback.corpusCase, afterDismissal.corpusCase, afterReopening.corpusCase],
        [beforeFeedback.record, afterDismissal.record, substitutedRecord],
      ),
    ).toThrow('Recorded evaluation invalid input');
  });
});
