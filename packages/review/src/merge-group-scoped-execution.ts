import type { CheckRunWriter } from './check-run.js';
import {
  createMergeGroupReuseCoordinator,
  type CompletedMergeGroupSource,
  type MergeGroupComparison,
  type MergeGroupDelivery,
  type MergeGroupReuseResult,
} from './merge-group-reuse.js';

export interface MergeGroupSpecialistRequest {
  readonly agentId: string;
  readonly headSha: string;
  readonly signal?: AbortSignal;
}

export interface MergeGroupSpecialistReceipt {
  readonly agentId: string;
  readonly headSha: string;
}

export type MergeGroupSpecialist = (
  request: MergeGroupSpecialistRequest,
) => Promise<MergeGroupSpecialistReceipt>;

export interface MergeGroupScopedExecutionResult {
  readonly kind: 'scoped';
  readonly headSha: string;
  readonly completed: readonly MergeGroupSpecialistReceipt[];
  readonly unfinished: {
    readonly agentId: string;
    readonly reason: 'cancelled' | 'failed' | 'mismatched_receipt';
  }[];
}

export type MergeGroupScopedResult =
  MergeGroupScopedExecutionResult | Exclude<MergeGroupReuseResult, { readonly kind: 'scoped' }>;

/** Opt-in bridge from the reuse coordinator's scoped plan to local specialist dispatch. */
export function createMergeGroupScopedExecution(
  writer: CheckRunWriter,
  dashboardOrigin: string,
  specialist: MergeGroupSpecialist,
) {
  const coordinate = createMergeGroupReuseCoordinator(writer, dashboardOrigin);
  return async function execute(
    comparison: MergeGroupComparison,
    delivery: MergeGroupDelivery,
    source: CompletedMergeGroupSource,
    signal?: AbortSignal,
  ): Promise<MergeGroupScopedResult> {
    const result = await coordinate(comparison, delivery, source, signal);
    if (result.kind !== 'scoped') return result;

    const completed: MergeGroupSpecialistReceipt[] = [];
    const unfinished: MergeGroupScopedExecutionResult['unfinished'] = [];
    for (let index = 0; index < result.agents.length; index++) {
      const agentId = result.agents[index]!;
      if (signal?.aborted) {
        unfinished.push(
          ...result.agents
            .slice(index)
            .map((id) => ({ agentId: id, reason: 'cancelled' as const })),
        );
        break;
      }
      try {
        const receipt = await specialist({
          agentId,
          headSha: result.headSha,
          ...(signal ? { signal } : {}),
        });
        if (signal?.aborted) {
          unfinished.push({ agentId, reason: 'cancelled' });
          unfinished.push(
            ...result.agents
              .slice(index + 1)
              .map((id) => ({ agentId: id, reason: 'cancelled' as const })),
          );
          break;
        } else {
          const receiptAgentId = receipt?.agentId;
          const receiptHeadSha = receipt?.headSha;
          if (receiptAgentId !== agentId || receiptHeadSha !== result.headSha) {
            unfinished.push({ agentId, reason: 'mismatched_receipt' });
          } else {
            completed.push(Object.freeze({ agentId: receiptAgentId, headSha: receiptHeadSha }));
          }
        }
      } catch {
        unfinished.push({ agentId, reason: signal?.aborted ? 'cancelled' : 'failed' });
        if (signal?.aborted) {
          unfinished.push(
            ...result.agents
              .slice(index + 1)
              .map((id) => ({ agentId: id, reason: 'cancelled' as const })),
          );
          break;
        }
      }
    }
    return { kind: 'scoped', headSha: result.headSha, completed, unfinished };
  };
}
