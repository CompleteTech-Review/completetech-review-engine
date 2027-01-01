import { EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';
import {
  assessFaultHookPhaseOrder,
  type PositionedFaultHookObservation,
} from './fault-hook-phase-order.js';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const selectionSchema = z.strictObject({
  testCaseId: id,
  expectedOperation: id,
  finalAttemptId: id,
});
const positionedObservationSchema = scopeSchema.extend({
  sequencePosition: z.number().int().min(0).safe(),
  testCaseId: id,
  attemptId: id,
  expectedOperation: id,
  findingId: id.nullable(),
  tool: z.literal('fault-hook-tests'),
  origin: z.enum(['action', 'alert', 'check-run']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  kind: z.enum(['setup', 'hook', 'recovery', 'teardown']),
  status: z.enum([
    'passed',
    'failed',
    'triggered',
    'disabled',
    'not-triggered',
    'not-evaluated',
    'verified',
    'missing',
  ]),
  hookId: id.nullable(),
  observedOperation: id.nullable(),
  evidenceRef: id,
});
const replayInputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  complete: z.boolean(),
  finalAttempts: z.array(selectionSchema).max(500),
  evidence: z.array(positionedObservationSchema).max(1000),
});

/** Caller-confirmed final attempt binding for one test case and expected operation. */
export type FaultHookFinalCaseSelection = z.infer<typeof selectionSchema>;

/** Bounded input for offline final-attempt fault-hook phase replay. */
export type FaultHookFinalCaseReplayInput = {
  scope: { tenantId: string; installationId: number; repositoryId: number; headSha: string };
  finding: { id: string; headSha: string; evidenceLevel: string };
  complete: boolean;
  finalAttempts: FaultHookFinalCaseSelection[];
  evidence: PositionedFaultHookObservation[];
};

function caseKey(testCaseId: string, expectedOperation: string): string {
  return JSON.stringify([testCaseId, expectedOperation]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Filters caller-supplied fault-hook phase observations to the caller-confirmed
 * final attempt per test case and expected operation, then evaluates only that
 * selected snapshot through `assessFaultHookPhaseOrder`.
 *
 * Opaque attempt IDs and array arrival positions are never used to pick a final
 * attempt. This helper does not execute faults or authenticate provenance.
 */
export function assessFaultHookFinalCaseReplay(input: FaultHookFinalCaseReplayInput) {
  const { scope, finding, complete, finalAttempts, evidence } = replayInputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    evidence.some((item) =>
      (['tenantId', 'installationId', 'repositoryId', 'headSha'] as const).some(
        (key) => item[key] !== scope[key],
      ),
    )
  ) {
    throw new Error('ResilienceGuard fault-hook scope mismatch');
  }

  const finalAttemptByCase = new Map<string, FaultHookFinalCaseSelection>();
  for (const selection of finalAttempts) {
    const key = caseKey(selection.testCaseId, selection.expectedOperation);
    const existing = finalAttemptByCase.get(key);
    if (existing) {
      if (existing.finalAttemptId !== selection.finalAttemptId) {
        throw new Error('Conflicting final fault-hook attempt selection');
      }
      throw new Error('Duplicate final fault-hook attempt selection');
    }
    finalAttemptByCase.set(key, selection);
  }

  const selected: PositionedFaultHookObservation[] = [];
  const selectedCountByCase = new Map<string, number>();
  const supersededRefs = new Set<string>();
  const excludedRefs = new Set<string>();

  for (const item of evidence) {
    const key = caseKey(item.testCaseId, item.expectedOperation);
    const selection = finalAttemptByCase.get(key);
    if (!selection) {
      excludedRefs.add(item.evidenceRef);
      continue;
    }
    if (selection.finalAttemptId !== item.attemptId) {
      supersededRefs.add(item.evidenceRef);
      excludedRefs.add(item.evidenceRef);
      continue;
    }
    selected.push(item);
    selectedCountByCase.set(key, (selectedCountByCase.get(key) ?? 0) + 1);
  }

  const assessed = assessFaultHookPhaseOrder({
    scope,
    finding,
    complete,
    evidence: selected,
  });

  const selectedAttempts = [...finalAttemptByCase.entries()]
    .map(([key, selection]) => ({
      testCaseId: selection.testCaseId,
      expectedOperation: selection.expectedOperation,
      finalAttemptId: selection.finalAttemptId,
      observationCount: selectedCountByCase.get(key) ?? 0,
    }))
    .sort(
      (left, right) =>
        compareText(left.testCaseId, right.testCaseId) ||
        compareText(left.expectedOperation, right.expectedOperation) ||
        compareText(left.finalAttemptId, right.finalAttemptId),
    );

  return {
    ...assessed,
    selectedAttempts,
    supersededEvidenceRefs: [...supersededRefs].sort(compareText),
    excludedEvidenceRefs: [...excludedRefs].sort(compareText),
  };
}
