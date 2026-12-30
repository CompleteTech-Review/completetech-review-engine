import { describe, expect, it } from 'vitest';
import {
  FingerprintAnchorError,
  MockModelGateway,
  runMockReview,
  runMockReviewWithReconciliation,
  type ReconciliationPrior,
  type ReviewInput,
} from '../src/index.js';
import {
  projectPostedFingerprintHistory,
  type PostedFingerprintReceiptObservation,
} from '../src/posted-fingerprint-history.js';
import { planReviewWithPostedFingerprints } from '../src/publisher.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const algorithm = 'ctr-finding/v2';
const anchorCodec = 'typescript-5.9.3/ast-v1';
const identity = { algorithm, anchorCodec };
const scope = {
  tenantId: 'tenant',
  repository: 'sample/replay-repo',
  pullRequestNumber: 42,
};
const receiptScope = { ...scope, algorithm, anchorCodec };
const targetPath = 'src/target.ts';
const targetTestPath = 'src/target.test.ts';
const newPath = 'src/new.ts';
const newTestPath = 'src/new.test.ts';
const testPlaceholder = 'export {};\n';

const heads = {
  initial: '1'.repeat(40),
  shifted: '2'.repeat(40),
  fixed: '3'.repeat(40),
  regressed: '4'.repeat(40),
  ambiguous: '5'.repeat(40),
};

const sources = {
  initial: ['export function check(value: string) {', '  return eval(value);', '}', ''].join('\n'),
  shifted: [
    '// leading context 1',
    '// leading context 2',
    '// leading context 3',
    'export function check(value: string) {',
    '  return eval(value);',
    '}',
    '',
  ].join('\n'),
  fixed: ['export function check(value: string) {', '  return value.trim();', '}', ''].join('\n'),
  regressed: [
    '// leading context 1',
    'export function check(value: string) {',
    '  return eval(value);',
    '}',
    '',
  ].join('\n'),
  newFile: ['export function parse(input: string) {', '  return eval(input);', '}', ''].join('\n'),
  summaryControl: ['export function audit(input: string) {', '  return eval(input);', '}', ''].join(
    '\n',
  ),
  plannedControl: [
    'export function inspect(input: string) {',
    '  return eval(input);',
    '}',
    '',
  ].join('\n'),
  failedControl: [
    'export function evaluate(input: string) {',
    '  return eval(input);',
    '}',
    '',
  ].join('\n'),
  ambiguous: [
    'export function check(value: string) {',
    '  eval(value);',
    '  return eval(value);',
    '}',
    '',
  ].join('\n'),
};

function makeInput(
  headSha: string,
  files: readonly { path: string; content: string }[],
): ReviewInput {
  return {
    ...scope,
    headSha,
    files,
  };
}

function makePrior(
  headSha: string,
  content: string,
  fingerprint: string,
  state: ReconciliationPrior['state'],
): ReconciliationPrior {
  return {
    ...scope,
    headSha,
    path: targetPath,
    content,
    fingerprint,
    state,
    agentKey: 'mock-reviewer',
    rule: 'security/no-eval',
    algorithm,
    anchorCodec,
  };
}

async function computeEvalFingerprint(path: string, content: string): Promise<string> {
  const response = await new MockModelGateway().complete({
    headSha: heads.initial,
    files: [{ path, content }],
  });
  const finding = response.findings[0];
  if (!finding) throw new Error(`Expected mock eval finding for ${path}`);
  expect(finding.fingerprint).toMatch(/^[0-9a-f]{32}$/);
  return finding.fingerprint;
}

describe('regression and publication history replay', () => {
  it('tracks one PR across four heads while separating reconciliation from repeat-comment suppression', async () => {
    const emptyProjection = projectPostedFingerprintHistory({
      ...receiptScope,
      complete: true,
      observations: [],
    });
    expect(emptyProjection.status).toBe('projected');
    if (emptyProjection.status !== 'projected') throw new Error('expected empty projection');

    // Head 1: initial confirmed inline finding.
    const head1 = await runMockReview(
      makeInput(heads.initial, [
        { path: targetPath, content: sources.initial },
        { path: targetTestPath, content: testPlaceholder },
      ]),
    );
    expect(head1.fingerprintIdentity).toEqual(identity);
    const initialFinding = head1.findings[0];
    expect(initialFinding).toBeDefined();
    if (!initialFinding) throw new Error('Expected initial finding');
    expect(head1.findings).toHaveLength(1);
    expect(initialFinding.line).toBe(2);
    expect(initialFinding.fingerprint).toMatch(/^[0-9a-f]{32}$/);

    const head1Plan = planReviewWithPostedFingerprints(
      head1,
      syntheticDiffContext(head1),
      emptyProjection.history,
    );
    expect(head1Plan.payload.noiseBudget.inlineFindingIds).toEqual([initialFinding.id]);
    expect(head1Plan.payload.noiseBudget.summaryFindingIds).toEqual([]);
    expect(head1Plan.postedOnSuccess).toEqual([initialFinding.fingerprint]);

    // Real computed control fingerprints for summary, planned and failed receipts.
    const summaryControlFp = await computeEvalFingerprint(
      'src/summary-control.ts',
      sources.summaryControl,
    );
    const plannedControlFp = await computeEvalFingerprint(
      'src/planned-control.ts',
      sources.plannedControl,
    );
    const failedControlFp = await computeEvalFingerprint(
      'src/failed-control.ts',
      sources.failedControl,
    );

    const confirmedInlineReceipt: PostedFingerprintReceiptObservation = {
      receiptId: 'receipt-head1-inline',
      ...receiptScope,
      fingerprint: initialFinding.fingerprint,
      placement: 'inline',
      outcome: 'confirmed',
    };
    const projectedAfterHead1 = projectPostedFingerprintHistory({
      ...receiptScope,
      complete: true,
      observations: [
        confirmedInlineReceipt,
        // Replayed identical receipt collapses cleanly to one entry.
        confirmedInlineReceipt,
        {
          ...confirmedInlineReceipt,
          receiptId: 'receipt-summary-control',
          fingerprint: summaryControlFp,
          placement: 'summary',
          outcome: 'confirmed',
        },
        {
          ...confirmedInlineReceipt,
          receiptId: 'receipt-planned-control',
          fingerprint: plannedControlFp,
          placement: 'inline',
          outcome: 'planned',
        },
        {
          ...confirmedInlineReceipt,
          receiptId: 'receipt-failed-control',
          fingerprint: failedControlFp,
          placement: 'inline',
          outcome: 'failed',
        },
      ],
    });
    expect(projectedAfterHead1.status).toBe('projected');
    if (projectedAfterHead1.status !== 'projected') throw new Error('expected projected history');
    expect(projectedAfterHead1.history.fingerprints).toEqual([initialFinding.fingerprint]);

    // Head 2: line shift. Reconciliation reports the moved line; history suppresses repeat inline post.
    const head2 = await runMockReviewWithReconciliation(
      makeInput(heads.shifted, [
        { path: targetPath, content: sources.shifted },
        { path: targetTestPath, content: testPlaceholder },
      ]),
      makePrior(heads.initial, sources.initial, initialFinding.fingerprint, 'open'),
    );
    expect(head2.reconciliation).toMatchObject({
      basis: 'supplied-snapshots-and-caller-asserted-history',
      priorHeadSha: heads.initial,
      currentHeadSha: heads.shifted,
      fingerprint: initialFinding.fingerprint,
      path: targetPath,
      classification: 'unchanged',
      reason: 'matched',
      currentLine: 5,
    });
    expect(head2.findings).toHaveLength(1);
    expect(head2.findings[0]?.fingerprint).toBe(initialFinding.fingerprint);
    expect(head2.findings[0]?.line).toBe(5);

    const head2Plan = planReviewWithPostedFingerprints(
      head2,
      syntheticDiffContext(head2),
      projectedAfterHead1.history,
    );
    expect(head2Plan.payload.noiseBudget.inlineFindingIds).toEqual([]);
    expect(head2Plan.payload.noiseBudget.summaryFindingIds).toEqual([head2.findings[0]!.id]);
    expect(head2Plan.postedOnSuccess).toEqual([]);

    // Head 3: fix removes eval in the observed file scope.
    const head3 = await runMockReviewWithReconciliation(
      makeInput(heads.fixed, [
        { path: targetPath, content: sources.fixed },
        { path: targetTestPath, content: testPlaceholder },
      ]),
      makePrior(heads.shifted, sources.shifted, initialFinding.fingerprint, 'open'),
    );
    expect(head3.reconciliation).toMatchObject({
      basis: 'supplied-snapshots-and-caller-asserted-history',
      priorHeadSha: heads.shifted,
      currentHeadSha: heads.fixed,
      fingerprint: initialFinding.fingerprint,
      path: targetPath,
      classification: 'resolved_in_observed_scope',
      reason: 'absent',
    });
    expect(head3.findings).toHaveLength(0);

    const head3Plan = planReviewWithPostedFingerprints(
      head3,
      syntheticDiffContext(head3),
      projectedAfterHead1.history,
    );
    expect(head3Plan.payload.noiseBudget.inlineFindingIds).toEqual([]);
    expect(head3Plan.payload.noiseBudget.summaryFindingIds).toEqual([]);
    expect(head3Plan.postedOnSuccess).toEqual([]);

    // Head 4: recurrence (verified against retained head2 source evidence, NOT head3 where eval is absent)
    // alongside a genuinely new eval finding under a tight maxInlineComments: 1 noise budget.
    const head4 = await runMockReviewWithReconciliation(
      makeInput(heads.regressed, [
        { path: targetPath, content: sources.regressed },
        { path: targetTestPath, content: testPlaceholder },
        { path: newPath, content: sources.newFile },
        { path: newTestPath, content: testPlaceholder },
      ]),
      makePrior(heads.shifted, sources.shifted, initialFinding.fingerprint, 'resolved'),
    );
    expect(head4.reconciliation).toMatchObject({
      basis: 'supplied-snapshots-and-caller-asserted-history',
      priorHeadSha: heads.shifted,
      currentHeadSha: heads.regressed,
      fingerprint: initialFinding.fingerprint,
      path: targetPath,
      classification: 'regressed',
      reason: 'matched',
      currentLine: 3,
    });

    const recurringFinding = head4.findings.find((finding) => finding.file === targetPath);
    const newFinding = head4.findings.find((finding) => finding.file === newPath);
    expect(recurringFinding).toBeDefined();
    expect(newFinding).toBeDefined();
    if (!recurringFinding || !newFinding) throw new Error('Expected recurring and new findings');
    expect(recurringFinding.fingerprint).toBe(initialFinding.fingerprint);
    expect(recurringFinding.line).toBe(3);
    expect(newFinding.fingerprint).toMatch(/^[0-9a-f]{32}$/);
    expect(newFinding.fingerprint).not.toBe(initialFinding.fingerprint);

    const tightBudgetHead4 = {
      ...head4,
      policy: {
        ...head4.policy,
        values: { ...head4.policy.values, maxInlineComments: 1 },
      },
    };
    const head4Plan = planReviewWithPostedFingerprints(
      tightBudgetHead4,
      syntheticDiffContext(tightBudgetHead4),
      projectedAfterHead1.history,
    );
    // Reconciliation reports regressed; publication history still suppresses the repeat inline comment
    // so the genuinely new finding keeps the single inline slot.
    expect(head4Plan.payload.noiseBudget.maxInlineComments).toBe(1);
    expect(head4Plan.payload.noiseBudget.inlineFindingIds).toEqual([newFinding.id]);
    expect(head4Plan.payload.noiseBudget.summaryFindingIds).toEqual([recurringFinding.id]);
    expect(head4Plan.postedOnSuccess).toEqual([newFinding.fingerprint]);

    // Sanity check: without history, the tight noise budget only allows one finding inline.
    const head4WithoutHistory = planReviewWithPostedFingerprints(
      tightBudgetHead4,
      syntheticDiffContext(tightBudgetHead4),
      emptyProjection.history,
    );
    expect(head4WithoutHistory.payload.noiseBudget.inlineFindingIds).toHaveLength(1);
    expect(head4WithoutHistory.payload.noiseBudget.summaryFindingIds).toHaveLength(1);
  }, 30000);

  it('blocks projection when receipt history is incomplete or ambiguous', async () => {
    const fingerprint = await computeEvalFingerprint(targetPath, sources.initial);
    const receipt: PostedFingerprintReceiptObservation = {
      receiptId: 'receipt-inline-1',
      ...receiptScope,
      fingerprint,
      placement: 'inline',
      outcome: 'confirmed',
    };

    expect(
      projectPostedFingerprintHistory({
        ...receiptScope,
        complete: false,
        observations: [receipt],
      }),
    ).toEqual({ status: 'blocked', reason: 'incomplete' });

    expect(
      projectPostedFingerprintHistory({
        ...receiptScope,
        complete: true,
        observations: [{ ...receipt, receiptId: 'receipt-ambiguous', outcome: 'ambiguous' }],
      }),
    ).toEqual({ status: 'blocked', reason: 'ambiguous' });
  });

  it('reports unknown reconciliation when prior target bytes lack the finding or current anchors are ambiguous', async () => {
    const fingerprint = await computeEvalFingerprint(targetPath, sources.initial);

    // Passing head3's fixed bytes as prior evidence fails verification of the target fingerprint.
    const unverifiedPrior = await runMockReviewWithReconciliation(
      makeInput(heads.regressed, [
        { path: targetPath, content: sources.regressed },
        { path: targetTestPath, content: testPlaceholder },
      ]),
      makePrior(heads.fixed, sources.fixed, fingerprint, 'resolved'),
    );
    expect(unverifiedPrior.reconciliation).toMatchObject({
      classification: 'unknown',
      reason: 'target_unverified',
    });

    // Two indistinguishable eval calls in the current snapshot fail closed with UNANCHORABLE
    // inside the mock gateway before reconciliation can guess a match.
    await expect(
      runMockReviewWithReconciliation(
        makeInput(heads.ambiguous, [
          { path: targetPath, content: sources.ambiguous },
          { path: targetTestPath, content: testPlaceholder },
        ]),
        makePrior(heads.initial, sources.initial, fingerprint, 'open'),
      ),
    ).rejects.toMatchObject({
      name: FingerprintAnchorError.name,
      code: 'UNANCHORABLE',
    });
  }, 30000);
});
