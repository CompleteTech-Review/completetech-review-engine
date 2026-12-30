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

export interface MergeGroupCurrentBinding {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}

export type MergeGroupBindingReader = (
  expected: MergeGroupCurrentBinding,
  signal?: AbortSignal,
) => Promise<MergeGroupCurrentBinding>;

export interface MergeGroupScopedExecutionOptions {
  readonly readCurrentBinding?: MergeGroupBindingReader;
}

export type MergeGroupScopedUnfinishedReason =
  'cancelled' | 'failed' | 'mismatched_receipt' | 'binding_changed' | 'binding_read_failed';

export interface MergeGroupScopedExecutionResult {
  readonly kind: 'scoped';
  readonly headSha: string;
  readonly completed: readonly MergeGroupSpecialistReceipt[];
  readonly unfinished: {
    readonly agentId: string;
    readonly reason: MergeGroupScopedUnfinishedReason;
  }[];
}

export type MergeGroupScopedResult =
  MergeGroupScopedExecutionResult | Exclude<MergeGroupReuseResult, { readonly kind: 'scoped' }>;

type BindingCheckResult = 'ok' | 'cancelled' | 'binding_changed' | 'binding_read_failed';

const shaPattern = /^[0-9a-f]{40}$/;

async function checkCurrentBinding(
  readCurrentBinding: MergeGroupBindingReader,
  expected: MergeGroupCurrentBinding,
  signal?: AbortSignal,
): Promise<BindingCheckResult> {
  if (signal?.aborted) return 'cancelled';
  let observed: MergeGroupCurrentBinding;
  try {
    observed = await readCurrentBinding(
      Object.freeze({
        installationId: expected.installationId,
        repositoryId: expected.repositoryId,
        headSha: expected.headSha,
      }),
      signal,
    );
  } catch {
    return signal?.aborted ? 'cancelled' : 'binding_read_failed';
  }
  if (signal?.aborted) return 'cancelled';
  if (!observed || typeof observed !== 'object') return 'binding_read_failed';
  let installationId: number;
  let repositoryId: number;
  let headSha: string;
  try {
    installationId = observed.installationId;
    repositoryId = observed.repositoryId;
    headSha = observed.headSha;
  } catch {
    return 'binding_read_failed';
  }
  if (
    typeof installationId !== 'number' ||
    !Number.isSafeInteger(installationId) ||
    installationId <= 0 ||
    typeof repositoryId !== 'number' ||
    !Number.isSafeInteger(repositoryId) ||
    repositoryId <= 0 ||
    typeof headSha !== 'string' ||
    !shaPattern.test(headSha)
  ) {
    return 'binding_read_failed';
  }
  if (
    installationId !== expected.installationId ||
    repositoryId !== expected.repositoryId ||
    headSha !== expected.headSha
  ) {
    return 'binding_changed';
  }
  return 'ok';
}

/** Opt-in bridge from the reuse coordinator's scoped plan to local specialist dispatch. */
export function createMergeGroupScopedExecution(
  writer: CheckRunWriter,
  dashboardOrigin: string,
  specialist: MergeGroupSpecialist,
  options?: MergeGroupScopedExecutionOptions,
) {
  const coordinate = createMergeGroupReuseCoordinator(writer, dashboardOrigin);
  const readCurrentBinding = options?.readCurrentBinding;
  return async function execute(
    comparison: MergeGroupComparison,
    delivery: MergeGroupDelivery,
    source: CompletedMergeGroupSource,
    signal?: AbortSignal,
  ): Promise<MergeGroupScopedResult> {
    let expectedInstallationId: number | undefined;
    let expectedRepositoryId: number | undefined;
    try {
      expectedInstallationId = delivery?.installationId;
      expectedRepositoryId = delivery?.repositoryId;
    } catch {
      // coordinate validates delivery and rejects invalid inputs.
    }
    const result = await coordinate(comparison, delivery, source, signal);
    if (result.kind !== 'scoped') return result;

    const expectedBinding: MergeGroupCurrentBinding = Object.freeze({
      installationId: expectedInstallationId!,
      repositoryId: expectedRepositoryId!,
      headSha: result.headSha,
    });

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
      if (readCurrentBinding) {
        const preCheck = await checkCurrentBinding(readCurrentBinding, expectedBinding, signal);
        if (preCheck !== 'ok') {
          unfinished.push(
            ...result.agents.slice(index).map((id) => ({ agentId: id, reason: preCheck })),
          );
          break;
        }
      }
      try {
        const receipt = await specialist({
          agentId,
          headSha: result.headSha,
          ...(signal ? { signal } : {}),
        });
        if (signal?.aborted) {
          unfinished.push(
            ...result.agents
              .slice(index)
              .map((id) => ({ agentId: id, reason: 'cancelled' as const })),
          );
          break;
        }
        if (readCurrentBinding) {
          const postCheck = await checkCurrentBinding(readCurrentBinding, expectedBinding, signal);
          if (postCheck !== 'ok') {
            unfinished.push(
              ...result.agents.slice(index).map((id) => ({ agentId: id, reason: postCheck })),
            );
            break;
          }
        }
        const receiptAgentId = receipt?.agentId;
        const receiptHeadSha = receipt?.headSha;
        if (receiptAgentId !== agentId || receiptHeadSha !== result.headSha) {
          unfinished.push({ agentId, reason: 'mismatched_receipt' });
        } else {
          completed.push(Object.freeze({ agentId: receiptAgentId, headSha: receiptHeadSha }));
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
