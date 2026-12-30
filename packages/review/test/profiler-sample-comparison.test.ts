import { describe, expect, it } from 'vitest';
import { assessPerfLensCi } from '../src/perf-lens-ci.js';
import {
  assessProfilerSampleComparison,
  type ProfilerSampleComparisonInput,
} from '../src/profiler-sample-comparison.js';

const HEAD_SHA = 'a'.repeat(40);
const BASELINE_SHA = 'b'.repeat(40);
const OTHER_SHA = 'c'.repeat(40);

function baseInput(): ProfilerSampleComparisonInput {
  return {
    scope: {
      tenantId: 'tenant-1',
      installationId: 1,
      repositoryId: 2,
      headSha: HEAD_SHA,
    },
    finding: {
      id: 'finding-1',
      headSha: HEAD_SHA,
      evidenceLevel: 'static_tool',
    },
    reviewId: 'review-1',
    complete: true,
    sampleSets: [
      {
        id: 'set-1',
        baseline: {
          workload: 'checkout-load',
          targetKind: 'symbol',
          target: 'renderCartItems',
          captureMethod: 'cpu-sampling',
          units: 'ms',
          window: { durationMs: 10000, startMs: 0, endMs: 10000 },
          revision: BASELINE_SHA,
          sampleCount: 100,
          value: 42.5,
        },
        current: {
          workload: 'checkout-load',
          targetKind: 'symbol',
          target: 'renderCartItems',
          captureMethod: 'cpu-sampling',
          units: 'ms',
          window: { durationMs: 10000, startMs: 0, endMs: 10000 },
          revision: HEAD_SHA,
          sampleCount: 180,
          value: 91.0,
        },
      },
    ],
    binding: {
      baselineRevision: BASELINE_SHA,
      headSha: HEAD_SHA,
      reviewId: 'review-1',
      findingId: 'finding-1',
      workload: 'checkout-load',
      targetKind: 'symbol',
      target: 'renderCartItems',
      captureMethod: 'cpu-sampling',
      units: 'ms',
      window: { durationMs: 10000, startMs: 0, endMs: 10000 },
      sampleSetId: 'set-1',
      outcome: 'reproduced',
      source: 'test',
      origin: 'action',
      tier: 1,
      evidenceRef: 'profiler-ref-1',
      executionAttestation: {
        verified: true,
        verifierId: 'ci-attestor-1',
        attestedAt: '2026-12-30T12:00:00Z',
      },
    },
  };
}

describe('assessProfilerSampleComparison', () => {
  it('promotes a verified matched regression through assessPerfLensComparison', () => {
    const input = baseInput();
    const result = assessProfilerSampleComparison(input);
    expect(result.status).toBe('matched');
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['profiler-ref-1']);
    expect(result.card).toBe('Matching CI evidence supports this finding.');
    expect(result.summary).toBe(result.card);
  });

  it('promotes a verified runtime-sourced profiler regression to runtime_verified', () => {
    const input = baseInput();
    input.binding.source = 'runtime';
    input.binding.tier = 2;
    const result = assessProfilerSampleComparison(input);
    expect(result.status).toBe('matched');
    expect(result.evidenceLevel).toBe('runtime_verified');
    expect(result.evidenceRefs).toEqual(['profiler-ref-1']);
  });

  it('does not prove reproduction from a higher sample count alone', () => {
    const passed = baseInput();
    passed.sampleSets[0]!.baseline!.sampleCount = 10;
    passed.sampleSets[0]!.current!.sampleCount = 10000;
    passed.sampleSets[0]!.current!.value = 500;
    passed.binding.outcome = 'passed';

    const passedResult = assessProfilerSampleComparison(passed);
    expect(passedResult.status).toBe('passed');
    expect(passedResult.evidenceLevel).toBe('static_tool');
    expect(passedResult.evidenceRefs).toEqual([]);

    const inconclusive = baseInput();
    inconclusive.sampleSets[0]!.current!.sampleCount = 10000;
    inconclusive.binding.outcome = 'inconclusive';

    const inconclusiveResult = assessProfilerSampleComparison(inconclusive);
    expect(inconclusiveResult.status).toBe('inconclusive');
    expect(inconclusiveResult.evidenceLevel).toBe('static_tool');
    expect(inconclusiveResult.evidenceRefs).toEqual([]);

    const unattested = baseInput();
    unattested.sampleSets[0]!.current!.sampleCount = 10000;
    unattested.binding.executionAttestation.verified = false;

    const unattestedResult = assessProfilerSampleComparison(unattested);
    expect(unattestedResult.status).toBe('unattested');
    expect(unattestedResult.evidenceLevel).toBe('static_tool');
    expect(unattestedResult.evidenceRefs).toEqual([]);
  });

  it('rejects mixed units as inconclusive without promoting evidence', () => {
    const input = baseInput();
    input.sampleSets[0]!.current!.units = 'samples';
    const result = assessProfilerSampleComparison(input);
    expect(result.status).toBe('units_mismatch');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toBe('CI evidence is available, but none reproduces this finding.');
    expect(result.summary).toBe(result.card);
  });

  it('rejects dissimilar capture windows as inconclusive', () => {
    const input = baseInput();
    input.sampleSets[0]!.current!.window = { durationMs: 30000, startMs: 0, endMs: 30000 };
    const result = assessProfilerSampleComparison(input);
    expect(result.status).toBe('window_mismatch');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toBe('CI evidence is available, but none reproduces this finding.');
    expect(result.summary).toBe(result.card);
  });

  it('rejects workload, target, and capture method mismatches', () => {
    const workloadMismatch = baseInput();
    workloadMismatch.sampleSets[0]!.current!.workload = 'search-load';
    expect(assessProfilerSampleComparison(workloadMismatch).status).toBe('workload_mismatch');
    expect(assessProfilerSampleComparison(workloadMismatch).evidenceLevel).toBe('static_tool');

    const targetMismatch = baseInput();
    targetMismatch.sampleSets[0]!.current!.target = 'formatPrice';
    expect(assessProfilerSampleComparison(targetMismatch).status).toBe('target_mismatch');
    expect(assessProfilerSampleComparison(targetMismatch).evidenceLevel).toBe('static_tool');

    const kindMismatch = baseInput();
    kindMismatch.sampleSets[0]!.current!.targetKind = 'stack';
    expect(assessProfilerSampleComparison(kindMismatch).status).toBe('target_mismatch');

    const methodMismatch = baseInput();
    methodMismatch.sampleSets[0]!.current!.captureMethod = 'heap-alloc';
    expect(assessProfilerSampleComparison(methodMismatch).status).toBe('capture_method_mismatch');
    expect(assessProfilerSampleComparison(methodMismatch).evidenceLevel).toBe('static_tool');
  });

  it('preserves existing card and summary language when stacks or samples are absent', () => {
    const emptyComplete = baseInput();
    emptyComplete.sampleSets = [];
    const expectedEmptyComplete = assessPerfLensCi({
      scope: emptyComplete.scope,
      finding: emptyComplete.finding,
      complete: true,
      evidence: [],
    });
    const emptyCompleteResult = assessProfilerSampleComparison(emptyComplete);
    expect(emptyCompleteResult.status).toBe('unavailable');
    expect(emptyCompleteResult.evidenceLevel).toBe('static_tool');
    expect(emptyCompleteResult.evidenceRefs).toEqual([]);
    expect(emptyCompleteResult.card).toBe(expectedEmptyComplete.card);
    expect(emptyCompleteResult.summary).toBe(expectedEmptyComplete.summary);

    const emptyIncomplete = baseInput();
    emptyIncomplete.sampleSets = [];
    emptyIncomplete.complete = false;
    const expectedEmptyIncomplete = assessPerfLensCi({
      scope: emptyIncomplete.scope,
      finding: emptyIncomplete.finding,
      complete: false,
      evidence: [],
    });
    const emptyIncompleteResult = assessProfilerSampleComparison(emptyIncomplete);
    expect(emptyIncompleteResult.status).toBe('unavailable');
    expect(emptyIncompleteResult.card).toBe(expectedEmptyIncomplete.card);
    expect(emptyIncompleteResult.summary).toBe(expectedEmptyIncomplete.summary);

    const missingCurrent = baseInput();
    delete missingCurrent.sampleSets[0]!.current;
    const missingCurrentResult = assessProfilerSampleComparison(missingCurrent);
    expect(missingCurrentResult.status).toBe('incomplete_pair');
    expect(missingCurrentResult.evidenceLevel).toBe('static_tool');
    expect(missingCurrentResult.evidenceRefs).toEqual([]);
    expect(missingCurrentResult.card).toBe(expectedEmptyIncomplete.card);
    expect(missingCurrentResult.summary).toBe(expectedEmptyIncomplete.summary);

    const emptyTarget = baseInput();
    emptyTarget.sampleSets[0]!.current!.target = '';
    expect(() => assessProfilerSampleComparison(emptyTarget)).toThrow();

    const paddedTarget = baseInput();
    paddedTarget.sampleSets[0]!.baseline!.target = ' renderCartItems';
    expect(() => assessProfilerSampleComparison(paddedTarget)).toThrow();
  });

  it('treats competing sample sets as inconclusive without choosing one arbitrarily', () => {
    const competing = baseInput();
    delete competing.binding.sampleSetId;
    competing.sampleSets.push({
      id: 'set-2',
      baseline: structuredClone(competing.sampleSets[0]!.baseline),
      current: structuredClone(competing.sampleSets[0]!.current),
    });

    const competingResult = assessProfilerSampleComparison(competing);
    expect(competingResult.status).toBe('competing_sample_sets');
    expect(competingResult.evidenceLevel).toBe('static_tool');
    expect(competingResult.evidenceRefs).toEqual([]);
    expect(competingResult.card).toBe(
      'CI evidence is available, but none reproduces this finding.',
    );

    const duplicateIds = baseInput();
    duplicateIds.sampleSets.push({
      id: 'set-1',
      baseline: structuredClone(duplicateIds.sampleSets[0]!.baseline),
      current: structuredClone(duplicateIds.sampleSets[0]!.current),
    });

    const duplicateResult = assessProfilerSampleComparison(duplicateIds);
    expect(duplicateResult.status).toBe('competing_sample_sets');
    expect(duplicateResult.evidenceLevel).toBe('static_tool');
    expect(duplicateResult.evidenceRefs).toEqual([]);
  });

  it('rejects stale heads and mismatched revision or finding bindings', () => {
    const staleCurrent = baseInput();
    staleCurrent.sampleSets[0]!.current!.revision = OTHER_SHA;
    const staleCurrentResult = assessProfilerSampleComparison(staleCurrent);
    expect(staleCurrentResult.status).toBe('revision_mismatch');
    expect(staleCurrentResult.evidenceLevel).toBe('static_tool');
    expect(staleCurrentResult.evidenceRefs).toEqual([]);

    const staleBaseline = baseInput();
    staleBaseline.sampleSets[0]!.baseline!.revision = OTHER_SHA;
    const staleBaselineResult = assessProfilerSampleComparison(staleBaseline);
    expect(staleBaselineResult.status).toBe('revision_mismatch');
    expect(staleBaselineResult.evidenceLevel).toBe('static_tool');

    const staleBindingHead = baseInput();
    staleBindingHead.binding.headSha = OTHER_SHA;
    const staleBindingHeadResult = assessProfilerSampleComparison(staleBindingHead);
    expect(staleBindingHeadResult.status).toBe('revision_mismatch');
    expect(staleBindingHeadResult.evidenceLevel).toBe('static_tool');

    const wrongFinding = baseInput();
    wrongFinding.binding.findingId = 'other-finding';
    const wrongFindingResult = assessProfilerSampleComparison(wrongFinding);
    expect(wrongFindingResult.status).toBe('finding_mismatch');
    expect(wrongFindingResult.evidenceLevel).toBe('static_tool');

    const wrongReview = baseInput();
    wrongReview.binding.reviewId = 'other-review';
    const wrongReviewResult = assessProfilerSampleComparison(wrongReview);
    expect(wrongReviewResult.status).toBe('finding_mismatch');
    expect(wrongReviewResult.evidenceLevel).toBe('static_tool');

    const scopeFindingMismatch = baseInput();
    scopeFindingMismatch.finding.headSha = OTHER_SHA;
    expect(() => assessProfilerSampleComparison(scopeFindingMismatch)).toThrow(
      /PerfLens CI scope mismatch/,
    );
  });

  it('rejects raw trace fields and does not mutate refused inputs', () => {
    const withRawTrace = {
      ...baseInput(),
      rawTrace: 'frames: foo -> bar',
    };
    const snapshot = structuredClone(withRawTrace);
    expect(() => assessProfilerSampleComparison(withRawTrace)).toThrow();
    expect(withRawTrace).toEqual(snapshot);

    const sampleWithFrames = baseInput();
    const mutated = {
      ...sampleWithFrames,
      sampleSets: [
        {
          ...sampleWithFrames.sampleSets[0],
          current: {
            ...sampleWithFrames.sampleSets[0]!.current,
            frames: ['a', 'b'],
          },
        },
      ],
    };
    expect(() => assessProfilerSampleComparison(mutated)).toThrow();
  });

  it('preserves stronger existing evidence levels on non-matching results', () => {
    const input = baseInput();
    input.finding.evidenceLevel = 'runtime_verified';
    input.sampleSets[0]!.current!.units = 'bytes';
    const result = assessProfilerSampleComparison(input);
    expect(result.status).toBe('units_mismatch');
    expect(result.evidenceLevel).toBe('runtime_verified');
    expect(result.evidenceRefs).toEqual([]);
  });
});
