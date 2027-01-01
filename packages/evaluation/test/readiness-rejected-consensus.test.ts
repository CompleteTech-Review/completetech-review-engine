import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseReadinessCorpus } from '../src/readiness-corpus.js';
import { runReadinessEvaluation } from '../src/readiness-runtime.js';

const fixturePath = fileURLToPath(
  new URL('./fixtures/readiness-rejected-consensus-v1.json', import.meta.url),
);

async function loadFixture() {
  return JSON.parse(await readFile(fixturePath, 'utf8'));
}

describe('rejected consensus readiness outcomes', () => {
  it('parses the synthetic corpus and matches the independently specified policy outcomes', async () => {
    const raw = await loadFixture();
    const corpus = parseReadinessCorpus(raw);
    expect(corpus.cases).toHaveLength(10);
    expect(new Set(corpus.cases.map((c) => c.class))).toEqual(
      new Set(['pass', 'advisory', 'block', 'inconclusive', 'fail_closed']),
    );

    // A finding rejection ends verification without creating a run-level dispute.
    // Inconclusive creates sticky human review. Acceptance after rejection is an
    // invalid lifecycle transition and is asserted separately below.
    const valid = {
      ...raw,
      cases: raw.cases.filter(
        (c: { id: string }) =>
          c.id !== 'advisory-rejected-then-accepted' && c.id !== 'blocker-rejected-then-accepted',
      ),
    };
    const report = await runReadinessEvaluation(valid);
    expect(report.policyFloor).toEqual({
      requiredMatchRate: 1,
      status: 'passed',
      matchedCases: 8,
      totalCases: 8,
    });
    expect(report.cases.every((c) => c.mismatches.length === 0)).toBe(true);
    expect(report.reviewedWorkflows).toEqual({ approved: 3, nonapproved: 5 });
    expect(report.publication).toEqual({ dryRun: true, actualWrites: 0, approvePlans: 1 });
    expect(report.modelQuality).toEqual({ status: 'not_measured', precision: null, recall: null });

    const advisoryRejected = report.cases.find((c) => c.caseId === 'advisory-rejected-only')!;
    expect(advisoryRejected.actual).toEqual({
      workflowState: 'approved_with_notes',
      checkConclusion: 'success',
      reviewEvent: 'COMMENT',
      completion: 'complete',
      blocking: false,
      requiresHuman: false,
    });
    expect(advisoryRejected.lifecycleStates).toEqual(['rejected']);

    const advisoryDisputed = report.cases.find(
      (c) => c.caseId === 'advisory-inconclusive-then-rejected',
    )!;
    expect(advisoryDisputed.actual).toEqual({
      workflowState: 'disputed',
      checkConclusion: 'action_required',
      reviewEvent: 'COMMENT',
      completion: 'awaiting_human',
      blocking: true,
      requiresHuman: true,
    });
    expect(advisoryDisputed.lifecycleStates).toEqual(['rejected']);
    expect(advisoryDisputed.reasons).toContain('explicit consensus was inconclusive');
  });

  it('keeps rejection after acceptance non-approving for both advisory and blocking findings', async () => {
    const report = await runReadinessEvaluation(
      await loadFixture().then((raw) => ({
        ...raw,
        cases: raw.cases.filter(
          (c: { id: string }) =>
            c.id !== 'advisory-rejected-then-accepted' && c.id !== 'blocker-rejected-then-accepted',
        ),
      })),
    );
    for (const id of ['advisory-accepted-then-rejected', 'blocker-accepted-then-rejected']) {
      const result = report.cases.find((c) => c.caseId === id)!;
      expect(result.policyTestcaseStatus).toBe('matched');
      expect(result.lifecycleStates).toEqual(['rejected']);
    }
    await expect(runReadinessEvaluation(await loadFixture())).rejects.toThrow(
      'cannot transition finding lifecycle from rejected to confirmed',
    );
  });

  it('fails the floor with the case and field when one literal expectation changes', async () => {
    const altered = await loadFixture();
    altered.cases.find((c: { id: string }) => c.id === 'blocker-rejected-only').expected.blocking =
      false;
    altered.cases = altered.cases.filter(
      (c: { id: string }) =>
        c.id !== 'advisory-rejected-then-accepted' && c.id !== 'blocker-rejected-then-accepted',
    );

    const report = await runReadinessEvaluation(altered);
    expect(report.policyFloor).toEqual({
      requiredMatchRate: 1,
      status: 'failed',
      matchedCases: 7,
      totalCases: 8,
    });
    const mismatch = report.cases.find((c) => c.caseId === 'blocker-rejected-only')!;
    expect(mismatch.mismatches).toEqual(['blocking']);
    expect(mismatch.actual.blocking).toBe(true);
  });
});
