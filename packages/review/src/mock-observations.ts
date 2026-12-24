import { MockModelGateway, type MockFindingObservation } from './mock-gateway.js';
import { runMockReview } from './pipeline.js';
import type { ReviewTelemetry } from './telemetry.js';
import type { MockReviewResult, ReviewInput } from './types.js';

/**
 * Opt-in offline mock execution with observations from the checks actually run.
 * The clock is supplied by the trusted execution owner. Custom-instruction findings
 * have a different agent and synthetic file and cannot use this one-agent binding.
 */
export async function runObservedMockReview(
  input: ReviewInput,
  options: { readonly now: () => Date },
  telemetry?: ReviewTelemetry,
): Promise<{
  readonly result: MockReviewResult;
  readonly observations: readonly MockFindingObservation[];
}> {
  if (input.customInstructions !== undefined)
    throw new Error('Observed mock review does not support custom instructions');
  if (!options || typeof options.now !== 'function')
    throw new TypeError('Observed mock review requires a clock');
  const gateway = new MockModelGateway();
  let observations: readonly MockFindingObservation[] | undefined;
  const result = await runMockReview(
    input,
    {
      async complete(request) {
        const captured = await gateway.completeObserved(request, options.now);
        observations = captured.observations;
        return captured.response;
      },
    },
    telemetry,
  );
  if (!observations || observations.length !== result.findings.length)
    throw new Error('Incomplete mock observations');
  const ids = new Set<string>();
  const bound = observations.map((observation, index) => {
    const finding = result.findings[index];
    if (!finding || finding.id !== observation.finding.id || ids.has(finding.id))
      throw new Error('Invalid mock observation binding');
    ids.add(finding.id);
    return { finding, evidence: observation.evidence };
  });
  return { result, observations: bound };
}
