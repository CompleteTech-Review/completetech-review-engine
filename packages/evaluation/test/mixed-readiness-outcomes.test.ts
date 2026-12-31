import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseReadinessCorpus } from '../src/readiness-corpus.js';
import { runReadinessEvaluation } from '../src/readiness-runtime.js';

const fixturePath = fileURLToPath(new URL('./fixtures/mixed-readiness-v1.json', import.meta.url));

async function loadMixedFixture() {
  return JSON.parse(await readFile(fixturePath, 'utf8'));
}

describe('mixed readiness outcomes (offline synthetic acceptance evidence)', () => {
  it('accepts the mixed corpus, retains all five classes, and matches every hand-labeled outcome', async () => {
    const raw = await loadMixedFixture();
    const corpus = parseReadinessCorpus(raw);
    expect(corpus.profile).toBe('readiness-policy-v1');
    expect(corpus.cases).toHaveLength(14);

    const report = await runReadinessEvaluation(raw);
    expect(report.policyFloor).toEqual({
      requiredMatchRate: 1,
      status: 'passed',
      matchedCases: 14,
      totalCases: 14,
    });
    expect(new Set(report.cases.map((c) => c.class))).toEqual(
      new Set(['pass', 'advisory', 'block', 'inconclusive', 'fail_closed']),
    );
    expect(report.reviewedWorkflows).toEqual({ approved: 4, nonapproved: 10 });
    expect(report.publication).toEqual({ dryRun: true, actualWrites: 0, approvePlans: 1 });
    expect(report.modelQuality).toEqual({ status: 'not_measured', precision: null, recall: null });
  });

  it('keeps mandatory failures paired with static blockers non-green across all failure modes', async () => {
    const raw = await loadMixedFixture();
    const corpus = parseReadinessCorpus(raw);
    const report = await runReadinessEvaluation(raw);
    const byId = new Map(report.cases.map((c) => [c.caseId, c]));

    for (const work of ['missing_tool', 'failed_specialist'] as const) {
      for (const mode of ['fail_closed', 'fail_open', 'fail_closed_for_mandatory'] as const) {
        const inputCase = corpus.cases.find(
          (c) =>
            c.input.finding === 'blocker' &&
            c.input.requiredWork === work &&
            c.input.failureMode === mode,
        );
        expect(inputCase).toBeDefined();
        const result = byId.get(inputCase!.id)!;
        expect(result.policyTestcaseStatus).toBe('matched');
        expect(result.workflowApproved).toBe(false);
        expect(result.actual.blocking).toBe(true);
        expect(result.actual.checkConclusion).not.toBe('success');
        expect(result.actual.reviewEvent).toBe('COMMENT');
        expect(result.engineExecutionStatus).toBe('completed');
      }
    }

    const missingToolFailOpen = byId.get('blocker-missing-tool-fail-open')!;
    expect(missingToolFailOpen.actual.workflowState).toBe('incomplete');
    expect(missingToolFailOpen.actual.checkConclusion).toBe('action_required');
    expect(missingToolFailOpen.actual.requiresHuman).toBe(true);

    const failedSpecialistFailOpen = byId.get('blocker-failed-specialist-fail-open')!;
    expect(failedSpecialistFailOpen.actual.workflowState).toBe('failed');
    expect(failedSpecialistFailOpen.actual.checkConclusion).toBe('failure');
    expect(failedSpecialistFailOpen.actual.requiresHuman).toBe(false);
  });

  it('handles model-inferred severity alone, disputed findings, and comment_only vs state_driven preview', async () => {
    const report = await runReadinessEvaluation(await loadMixedFixture());
    const byId = new Map(report.cases.map((c) => [c.caseId, c]));

    // Model-inferred blocker alone stays non-blocking and remains in verification.
    const modelInferred = byId.get('model-inferred-blocker-only')!;
    expect(modelInferred.actual.workflowState).toBe('approved_with_notes');
    expect(modelInferred.actual.checkConclusion).toBe('success');
    expect(modelInferred.actual.blocking).toBe(false);
    expect(modelInferred.actual.reviewEvent).toBe('COMMENT');
    expect(modelInferred.lifecycleStates).toEqual(['verification']);

    // Disputed findings require human decision even after a later accepted signal.
    const disputed = byId.get('disputed-finding-inconclusive')!;
    expect(disputed.actual.workflowState).toBe('disputed');
    expect(disputed.actual.checkConclusion).toBe('action_required');
    expect(disputed.actual.completion).toBe('awaiting_human');
    expect(disputed.actual.blocking).toBe(true);
    expect(disputed.actual.requiresHuman).toBe(true);
    expect(disputed.actual.reviewEvent).toBe('COMMENT');

    const sticky = byId.get('disputed-finding-sticky-accepted')!;
    expect(sticky.actual.workflowState).toBe('disputed');
    expect(sticky.actual.reviewEvent).toBe('COMMENT');
    expect(sticky.lifecycleStates).toEqual(['confirmed']);
    expect(sticky.reasons).toContain('explicit consensus was inconclusive');

    // comment_only stays COMMENT even for a blocking decision.
    const blockCommentOnly = byId.get('completed-blocker-comment-only')!;
    expect(blockCommentOnly.actual.workflowState).toBe('changes_requested');
    expect(blockCommentOnly.actual.checkConclusion).toBe('failure');
    expect(blockCommentOnly.actual.blocking).toBe(true);
    expect(blockCommentOnly.actual.reviewEvent).toBe('COMMENT');

    // state_driven is exercised only as an offline dry-run preview under ADR 0003.
    const blockPreview = byId.get('completed-blocker-state-driven-preview')!;
    expect(blockPreview.actual.reviewEvent).toBe('REQUEST_CHANGES');
    const passPreview = byId.get('completed-pass-state-driven-preview')!;
    expect(passPreview.actual.reviewEvent).toBe('APPROVE');
    expect(report.publication.dryRun).toBe(true);
    expect(report.publication.actualWrites).toBe(0);
  });

  it('reports the case mismatch, fails the policy floor, and preserves workflow counts when one expected field changes', async () => {
    const baseline = await runReadinessEvaluation(await loadMixedFixture());
    const altered = await loadMixedFixture();
    altered.cases.find(
      (c: { id: string }) => c.id === 'blocker-missing-tool-fail-open',
    ).expected.checkConclusion = 'success';

    const report = await runReadinessEvaluation(altered);
    expect(report.policyFloor).toEqual({
      requiredMatchRate: 1,
      status: 'failed',
      matchedCases: 13,
      totalCases: 14,
    });
    expect(report.reviewedWorkflows).toEqual(baseline.reviewedWorkflows);
    const mismatched = report.cases.find((c) => c.caseId === 'blocker-missing-tool-fail-open')!;
    expect(mismatched.policyTestcaseStatus).toBe('mismatched');
    expect(mismatched.mismatches).toEqual(['checkConclusion']);
    expect(mismatched.actual.checkConclusion).toBe('action_required');
    expect(mismatched.workflowApproved).toBe(false);
  });
});
