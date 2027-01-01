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
    (item) => item.kind === 'recovery' && (item.status === 'passed' || item.status === 'failed'),
  )) {
    const attemptEvents = evidence.filter((item) => sameAttempt(item, recovery));
    const forHook = (item: PositionedFaultHookObservation) =>
      item.hookId === null || item.hookId === recovery.hookId;
    const setups = attemptEvents.filter((item) => item.kind === 'setup' && forHook(item));
    const teardowns = attemptEvents.filter((item) => item.kind === 'teardown' && forHook(item));
    const setup = setups.length === 1 && setups[0]?.status === 'passed' ? setups[0] : undefined;
    const teardown =
      teardowns.length === 1 && teardowns[0]?.status === 'verified' ? teardowns[0] : undefined;
    const matchingTriggers = attemptEvents.filter(
      (item) =>
        item.kind === 'hook' &&
        item.status === 'triggered' &&
        item.hookId === recovery.hookId &&
        item.observedOperation === recovery.expectedOperation,
    );
    const trigger = matchingTriggers
      .filter((item) => item.sequencePosition < recovery.sequencePosition)
      .sort((left, right) => right.sequencePosition - left.sequencePosition)[0];
    for (const repeated of matchingTriggers.filter((item) => item !== trigger)) {
      const index = evidence.indexOf(repeated);
      ordered[index] = { ...ordered[index]!, status: 'not-triggered' };
    }
    const setupOrderInvalid =
      setup !== undefined &&
      trigger !== undefined &&
      setup.sequencePosition >= trigger.sequencePosition;
    const teardownOrderInvalid =
      teardown !== undefined && recovery.sequencePosition >= teardown.sequencePosition;
    if (!trigger || setupOrderInvalid || teardownOrderInvalid) {
      const index = evidence.indexOf(recovery);
      ordered[index] = { ...ordered[index]!, status: 'not-evaluated' };
    }
  }

  return assessResilienceGuardFaultHookResults({
    ...input,
    evidence: ordered,
  });
}
