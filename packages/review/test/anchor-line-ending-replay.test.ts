import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema } from '@ctr/core';
import {
  MockModelGateway,
  runMockReviewWithReconciliation,
  type ReconciliationPrior,
  type ReviewInput,
} from '../src/index.js';
import { runIncrementalWorkflowSmoke } from '../src/incremental-workflow-smoke.js';

const workflowDocument = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const workflowPin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';
const workflowDigest = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(WorkflowDocumentSchema.parse(value)))
    .digest('hex');

const baseSha = 'a'.repeat(40);
const crlfToLfHead = 'b'.repeat(40);
const lfToCrlfHead = 'c'.repeat(40);
const mixedHead = 'd'.repeat(40);
const absentHead = 'e'.repeat(40);
const reintroducedHead = 'f'.repeat(40);
const duplicateHead = '1'.repeat(40);

const targetPath = 'src/anchor-target.ts';
const steadyPath = 'src/steady.ts';

// Hand-counted original target snapshot (5 lines):
// 1: // base header
// 2: (blank)
// 3: export function evaluateTarget(input: string) {
// 4:   eval(input);
// 5: }
const baseLines = [
  '// base header',
  '',
  'export function evaluateTarget(input: string) {',
  '  eval(input);',
  '}',
  '',
];
const baseCrlf = baseLines.join('\r\n');
const baseLf = baseLines.join('\n');

const steadyContent = 'export function inspect(value: string) { eval(value); }\n';

// Hand-counted moved snapshot (14 lines plus trailing newline):
// 1:  // leading comment: café — 日本語 🚀
// 2:  (blank)
// 3:  /* block comment
// 4:   * résumé / naïve / Ω
// 5:   */
// 6:  (blank)
// 7:  export function earlierHelper(other: string) {
// 8:    eval(other);            <-- distinct earlier call (line 8)
// 9:  }
// 10: (blank)
// 11: // moved target below
// 12: export function evaluateTarget(input: string) {
// 13:   eval(input);            <-- target call (line 13)
// 14: }
const movedLines = [
  '// leading comment: café — 日本語 🚀',
  '',
  '/* block comment',
  ' * résumé / naïve / Ω',
  ' */',
  '',
  'export function earlierHelper(other: string) {',
  '  eval(other);',
  '}',
  '',
  '// moved target below',
  'export function evaluateTarget(input: string) {',
  '  eval(input);',
  '}',
  '',
];
const movedCrlf = movedLines.join('\r\n');
const movedLf = movedLines.join('\n');
const movedMixed = movedLines
  .slice(0, -1)
  .map((line, index) => `${line}${index % 2 === 0 ? '\r\n' : '\n'}`)
  .join('');

const EARLIER_CALL_LINE = 8;
const MOVED_TARGET_LINE = 13;

// Hand-counted absence snapshot (target call removed, earlier distinct call retained):
const absentMixed = [
  '// leading comment: café — 日本語 🚀',
  '',
  'export function earlierHelper(other: string) {',
  '  eval(other);',
  '}',
  '',
  'export function evaluateTarget(input: string) {',
  '  return input;',
  '}',
  '',
]
  .slice(0, -1)
  .map((line, index) => `${line}${index % 2 === 0 ? '\r\n' : '\n'}`)
  .join('');

// Ambiguous control: duplicate identical target anchors in the same scope.
const duplicateTarget = [
  '// leading comment: café — 日本語 🚀',
  '',
  'export function evaluateTarget(input: string) {',
  '  eval(input);',
  '  eval(input);',
  '}',
  '',
].join('\r\n');

async function makePrior(
  path: string,
  content: string,
  headSha: string,
  state: 'open' | 'resolved' = 'open',
): Promise<ReconciliationPrior> {
  const response = await new MockModelGateway().complete({
    headSha,
    files: [{ path, content }],
  });
  const finding = response.findings[0];
  if (!finding) throw new Error(`MockModelGateway did not produce a finding for ${path}`);
  return {
    tenantId: 'tenant',
    repository: 'org/repo',
    pullRequestNumber: 1,
    headSha,
    path,
    content,
    fingerprint: finding.fingerprint,
    state,
    agentKey: 'mock-reviewer',
    rule: 'security/no-eval',
    algorithm: 'ctr-finding/v2',
    anchorCodec: 'typescript-5.9.3/ast-v1',
  };
}

function makeReviewInput(headSha: string, path: string, content: string): ReviewInput {
  return {
    tenantId: 'tenant',
    repository: 'org/repo',
    pullRequestNumber: 1,
    headSha,
    files: [{ path, content }],
  };
}

async function runWorkflowReplay(
  headSha: string,
  changedContent: string,
  targetPrior: ReconciliationPrior,
) {
  if (workflowDigest(workflowDocument) !== workflowPin) {
    throw new Error('Workflow fixture pin mismatch');
  }
  const steadyPrior = await makePrior(steadyPath, steadyContent, baseSha, 'open');
  const priors = new Map<string, ReconciliationPrior>([
    ['moved-target', targetPrior],
    ['steady-finding', steadyPrior],
  ]);

  const specialist = vi.fn(async (request: { agentId: string; headSha: string }) => ({
    ...request,
    status: 'completed' as const,
  }));
  const observations: {
    findingId: string;
    headSha: string;
    reconciliation: Awaited<ReturnType<typeof runMockReviewWithReconciliation>>['reconciliation'];
  }[] = [];

  const verify = vi.fn(async (request: { findingId: string; headSha: string }) => {
    const prior = priors.get(request.findingId);
    if (!prior) throw new Error(`Missing prior for ${request.findingId}`);
    const content = request.findingId === 'moved-target' ? changedContent : steadyContent;
    const observed = await runMockReviewWithReconciliation(
      makeReviewInput(request.headSha, prior.path, content),
      prior,
    );
    if (observed.reconciliation.classification === 'unknown') {
      throw new Error(`Unknown observation: ${observed.reconciliation.reason}`);
    }
    observations.push({
      findingId: request.findingId,
      headSha: request.headSha,
      reconciliation: observed.reconciliation,
    });
    return {
      findingId: request.findingId,
      headSha: request.headSha,
      status: 'open' as const,
    };
  });

  const result = await runIncrementalWorkflowSmoke(
    workflowDocument,
    workflowPin,
    {
      baseSha: targetPrior.headSha,
      headSha,
      changes: [{ path: targetPath }],
      agents: [
        { id: 'security', paths: [targetPath] },
        { id: 'unrelated', paths: ['src/unrelated.ts'] },
      ],
      findings: [
        { id: 'moved-target', status: 'open' as const },
        { id: 'steady-finding', status: 'open' as const },
        { id: 'closed-finding', status: 'closed' as const },
      ],
    },
    { specialist, verify },
  );

  return { result, specialist, verify, observations };
}

describe('anchor line ending replay', () => {
  it('generates identical v2 fingerprints from CRLF and LF original bytes', async () => {
    const crlfPrior = await makePrior(targetPath, baseCrlf, baseSha);
    const lfPrior = await makePrior(targetPath, baseLf, baseSha);

    expect(crlfPrior.algorithm).toBe('ctr-finding/v2');
    expect(crlfPrior.anchorCodec).toBe('typescript-5.9.3/ast-v1');
    expect(crlfPrior.fingerprint).toBe(lfPrior.fingerprint);
  }, 30000);

  it('tracks moved target lines accurately across CRLF, LF, and mixed line endings with a distinct earlier call', async () => {
    const crlfPrior = await makePrior(targetPath, baseCrlf, baseSha);
    const lfPrior = await makePrior(targetPath, baseLf, baseSha);

    const earlierBase = [
      'export function earlierHelper(other: string) {',
      '  eval(other);',
      '}',
      '',
    ].join('\n');
    const earlierPrior = await makePrior(targetPath, earlierBase, baseSha);
    expect(earlierPrior.fingerprint).not.toBe(crlfPrior.fingerprint);

    const cases = [
      { label: 'CRLF -> LF', prior: crlfPrior, headSha: crlfToLfHead, content: movedLf },
      { label: 'LF -> CRLF', prior: lfPrior, headSha: lfToCrlfHead, content: movedCrlf },
      { label: 'CRLF -> mixed', prior: crlfPrior, headSha: mixedHead, content: movedMixed },
    ] as const;

    for (const testCase of cases) {
      const targetObserved = await runMockReviewWithReconciliation(
        makeReviewInput(testCase.headSha, targetPath, testCase.content),
        testCase.prior,
      );
      expect(targetObserved.reconciliation, testCase.label).toMatchObject({
        basis: 'supplied-snapshots-and-caller-asserted-history',
        priorHeadSha: baseSha,
        currentHeadSha: testCase.headSha,
        fingerprint: testCase.prior.fingerprint,
        path: targetPath,
        classification: 'unchanged',
        reason: 'matched',
        currentLine: MOVED_TARGET_LINE,
      });

      const earlierObserved = await runMockReviewWithReconciliation(
        makeReviewInput(testCase.headSha, targetPath, testCase.content),
        earlierPrior,
      );
      expect(earlierObserved.reconciliation, `${testCase.label} (earlier call)`).toMatchObject({
        basis: 'supplied-snapshots-and-caller-asserted-history',
        priorHeadSha: baseSha,
        currentHeadSha: testCase.headSha,
        fingerprint: earlierPrior.fingerprint,
        path: targetPath,
        classification: 'unchanged',
        reason: 'matched',
        currentLine: EARLIER_CALL_LINE,
      });
    }
  }, 30000);

  it('observes absence and detects reintroduction under explicitly resolved history', async () => {
    const openPrior = await makePrior(targetPath, baseCrlf, baseSha, 'open');
    const absentObserved = await runMockReviewWithReconciliation(
      makeReviewInput(absentHead, targetPath, absentMixed),
      openPrior,
    );
    expect(absentObserved.reconciliation).toEqual({
      basis: 'supplied-snapshots-and-caller-asserted-history',
      priorHeadSha: baseSha,
      currentHeadSha: absentHead,
      fingerprint: openPrior.fingerprint,
      path: targetPath,
      classification: 'resolved_in_observed_scope',
      reason: 'absent',
    });

    const resolvedPrior: ReconciliationPrior = {
      ...openPrior,
      state: 'resolved',
    };
    const stillAbsentObserved = await runMockReviewWithReconciliation(
      makeReviewInput(absentHead, targetPath, absentMixed),
      resolvedPrior,
    );
    expect(stillAbsentObserved.reconciliation).toEqual({
      basis: 'supplied-snapshots-and-caller-asserted-history',
      priorHeadSha: baseSha,
      currentHeadSha: absentHead,
      fingerprint: resolvedPrior.fingerprint,
      path: targetPath,
      classification: 'unchanged',
      reason: 'absent',
    });

    const reintroducedObserved = await runMockReviewWithReconciliation(
      makeReviewInput(reintroducedHead, targetPath, movedLf),
      resolvedPrior,
    );
    expect(reintroducedObserved.reconciliation).toEqual({
      basis: 'supplied-snapshots-and-caller-asserted-history',
      priorHeadSha: baseSha,
      currentHeadSha: reintroducedHead,
      fingerprint: resolvedPrior.fingerprint,
      path: targetPath,
      classification: 'regressed',
      reason: 'matched',
      currentLine: MOVED_TARGET_LINE,
    });
  }, 30000);

  it('rejects duplicate matching anchors as an ambiguous control', async () => {
    const openPrior = await makePrior(targetPath, baseCrlf, baseSha, 'open');
    await expect(
      runMockReviewWithReconciliation(
        makeReviewInput(duplicateHead, targetPath, duplicateTarget),
        openPrior,
      ),
    ).rejects.toThrow('Fingerprint anchor error: UNANCHORABLE');
  }, 30000);

  it('passes line-ending observations through the incremental workflow fixture and binds open IDs to the new head', async () => {
    const openPrior = await makePrior(targetPath, baseCrlf, baseSha, 'open');
    const { result, specialist, verify, observations } = await runWorkflowReplay(
      mixedHead,
      movedMixed,
      openPrior,
    );

    expect(result.outcome).toBe('completed');
    expect(result.plan?.agents).toEqual(['security']);
    expect(specialist).toHaveBeenCalledTimes(1);
    expect(specialist.mock.calls.map(([request]) => request)).toEqual([
      { agentId: 'security', headSha: mixedHead },
    ]);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(verify.mock.calls.map(([request]) => request)).toEqual([
      { findingId: 'moved-target', headSha: mixedHead },
      { findingId: 'steady-finding', headSha: mixedHead },
    ]);
    expect(result.verifications).toEqual([
      { findingId: 'moved-target', headSha: mixedHead, status: 'open' },
      { findingId: 'steady-finding', headSha: mixedHead, status: 'open' },
    ]);
    expect(observations).toEqual([
      {
        findingId: 'moved-target',
        headSha: mixedHead,
        reconciliation: expect.objectContaining({
          classification: 'unchanged',
          reason: 'matched',
          currentLine: MOVED_TARGET_LINE,
          priorHeadSha: baseSha,
          currentHeadSha: mixedHead,
        }),
      },
      {
        findingId: 'steady-finding',
        headSha: mixedHead,
        reconciliation: expect.objectContaining({
          classification: 'unchanged',
          reason: 'matched',
          currentLine: 1,
          priorHeadSha: baseSha,
          currentHeadSha: mixedHead,
        }),
      },
    ]);
    expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier', 'finish']);
  }, 30000);

  it('fails the incremental workflow fixture on duplicate matching anchors and prevents finish', async () => {
    const openPrior = await makePrior(targetPath, baseCrlf, baseSha, 'open');
    const { result, verify } = await runWorkflowReplay(duplicateHead, duplicateTarget, openPrior);

    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify.mock.calls[0]![0]).toEqual({ findingId: 'moved-target', headSha: duplicateHead });
    expect(result.outcome).toBe('failed');
    expect(result.trace).toEqual(['start', 'previous-findings', 'changed-code-verifier']);
    expect(result.graph.prevented).toEqual(['finish']);
    expect(result.verifications).toEqual([]);
  }, 30000);
});
