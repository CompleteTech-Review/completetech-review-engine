import { assessResilienceGuardFaultHookResults } from './resilience-fault-hook-results.js';

/** A normalized event position supplied by the trusted caller for one test attempt. */
export type PositionedFaultHookObservation = {
  sequencePosition: number;
  testCaseId: string;
  attemptId: string;
  expectedOperation: string;
  findingId: string | null;
  tenantId: string;
  installationId: number;
  repositoryId: number;
  headSha: string;
  tool: 'fault-hook-tests';
  origin: 'action' | 'alert' | 'check-run';
  tier: 1 | 2;
  source: 'test' | 'runtime';
  kind: 'setup' | 'hook' | 'recovery' | 'teardown';
  status: string;
  hookId: string | null;
  observedOperation: string | null;
  evidenceRef: string;
};

type PhaseOrderInput = {
  scope: { tenantId: string; installationId: number; repositoryId: number; headSha: string };
  finding: { id: string; headSha: string; evidenceLevel: string };
  complete: boolean;
  evidence: PositionedFaultHookObservation[];
};

function sameAttempt(
  left: PositionedFaultHookObservation,
  right: PositionedFaultHookObservation,
): boolean {
  return (
    left.testCaseId === right.testCaseId &&
    left.attemptId === right.attemptId &&
    left.expectedOperation === right.expectedOperation &&
    left.findingId === right.findingId &&
    left.tenantId === right.tenantId &&
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha &&
    left.tool === right.tool &&
    left.origin === right.origin &&
    left.tier === right.tier &&
    left.source === right.source
  );
}

/** Applies caller-provided event order before projecting normalized fault-hook assertions. */
export function assessFaultHookPhaseOrder(input: PhaseOrderInput) {
  if (
    input.evidence.some(
      (item) => !Number.isSafeInteger(item.sequencePosition) || item.sequencePosition < 0,
    )
  ) {
    throw new Error('Fault-hook sequence positions must be non-negative safe integers');
  }

  const evidence = [...input.evidence].sort(
    (left, right) => left.sequencePosition - right.sequencePosition,
  );
  const ordered = evidence.map(({ sequencePosition: _position, ...item }) => ({ ...item }));
  for (const recovery of evidence.filter(
    (item) => item.kind === 'recovery' && item.status === 'failed',
  )) {
    const attemptEvents = evidence.filter((item) => sameAttempt(item, recovery));
    const trigger = attemptEvents
      .filter(
        (item) =>
          item.kind === 'hook' &&
          item.status === 'triggered' &&
          item.hookId === recovery.hookId &&
          item.observedOperation === recovery.expectedOperation,
      )
      .filter((item) => item.sequencePosition < recovery.sequencePosition)
      .sort((left, right) => right.sequencePosition - left.sequencePosition)[0];
    for (const repeated of attemptEvents.filter(
      (item) =>
        item.kind === 'hook' &&
        item.status === 'triggered' &&
        item.hookId === recovery.hookId &&
        item.observedOperation === recovery.expectedOperation &&
        item.sequencePosition < recovery.sequencePosition &&
        item !== trigger,
    )) {
      const index = evidence.indexOf(repeated);
      ordered[index] = { ...ordered[index]!, status: 'not-triggered' };
    }
    const teardownIntervened = attemptEvents.some(
      (item) =>
        item.kind === 'teardown' &&
        (item.hookId === null || item.hookId === recovery.hookId) &&
        item.sequencePosition > (trigger?.sequencePosition ?? Number.MAX_SAFE_INTEGER) &&
        item.sequencePosition < recovery.sequencePosition,
    );
    if (!trigger || teardownIntervened) {
      const index = evidence.indexOf(recovery);
      ordered[index] = { ...ordered[index]!, status: 'not-evaluated' };
    }
  }

  return assessResilienceGuardFaultHookResults({
    ...input,
    evidence: ordered,
  });
}
