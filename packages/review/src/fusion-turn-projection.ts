import { splitFusionResults, type FusionMemberRecord } from '@ctr/core';
import {
  runFusionRubrics,
  type FusionRubricInput,
  type FusionTurn,
  type FusionTurnRequest,
} from './fusion-rubric-runner.js';

/** Run one fused turn and bind its response to the reviewed head and validated sections. */
export async function runFusionTurnProjection(
  input: FusionRubricInput,
  reviewedHeadSha: string,
  turn: FusionTurn<unknown>,
  signal?: AbortSignal,
): Promise<FusionMemberRecord[]> {
  if (!/^[0-9a-f]{40}$/.test(reviewedHeadSha)) throw new Error('Invalid reviewed head');

  return runFusionRubrics(
    input,
    async (request: FusionTurnRequest, turnSignal?: AbortSignal) => {
      const members = request.sections.map(({ agentKey }) => agentKey);
      const response = await turn(request, turnSignal);
      turnSignal?.throwIfAborted();
      if (!response || typeof response !== 'object') throw new Error('Invalid fusion response');
      const candidate = response as { results?: unknown; findings?: unknown };
      return splitFusionResults({
        members,
        headSha: reviewedHeadSha,
        results: candidate.results,
        findings: candidate.findings,
      });
    },
    signal,
  );
}
