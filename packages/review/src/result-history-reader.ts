import {
  projectResultHistory,
  type HistoricalResult,
  type ResultOutcome,
} from './result-history.js';

export interface ResultHistoryBinding {
  readonly tenantId: string;
  readonly repositoryId: number;
  readonly pullRequestNumber: number;
}

export interface BoundResultHistorySnapshot {
  readonly binding: ResultHistoryBinding;
  readonly complete: boolean;
  readonly results: readonly HistoricalResult[];
}

export type BoundResultHistoryReadResult =
  | {
      readonly status: 'available';
      readonly history: (HistoricalResult & { stale: boolean })[];
      readonly conclusion: ResultOutcome;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: 'partial_inventory' | 'changed_head' | 'scope_mismatch' | 'read_failed';
    };

export interface ReadBoundResultHistoryInput {
  /** A binding already authorized by the caller. This function does not authorize it. */
  readonly binding: ResultHistoryBinding;
  readonly expectedHeadSha: string;
  readonly requiredAgents: readonly string[];
  readonly getCurrentHead: () => string;
  readonly readFixture: (binding: ResultHistoryBinding) => Promise<BoundResultHistorySnapshot>;
}

const sha = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

const validBinding = (value: unknown): value is ResultHistoryBinding => {
  if (!value || typeof value !== 'object') return false;
  const binding = value as ResultHistoryBinding;
  return (
    typeof binding.tenantId === 'string' &&
    binding.tenantId.length > 0 &&
    Number.isSafeInteger(binding.repositoryId) &&
    binding.repositoryId > 0 &&
    Number.isSafeInteger(binding.pullRequestNumber) &&
    binding.pullRequestNumber > 0
  );
};

const sameBinding = (left: ResultHistoryBinding, right: ResultHistoryBinding): boolean =>
  left.tenantId === right.tenantId &&
  left.repositoryId === right.repositoryId &&
  left.pullRequestNumber === right.pullRequestNumber;

const unavailable = (
  reason: Extract<BoundResultHistoryReadResult, { status: 'unavailable' }>['reason'],
): BoundResultHistoryReadResult => ({ status: 'unavailable', reason });

/** Read and validate a complete fixture snapshot before passing it to the offline projection. */
export async function readBoundResultHistory(
  input: ReadBoundResultHistoryInput,
): Promise<BoundResultHistoryReadResult> {
  if (
    !input ||
    !validBinding(input.binding) ||
    !sha(input.expectedHeadSha) ||
    !Array.isArray(input.requiredAgents) ||
    input.requiredAgents.length === 0 ||
    typeof input.getCurrentHead !== 'function' ||
    typeof input.readFixture !== 'function'
  ) {
    return unavailable('scope_mismatch');
  }

  const capturedBinding: ResultHistoryBinding = {
    tenantId: input.binding.tenantId,
    repositoryId: input.binding.repositoryId,
    pullRequestNumber: input.binding.pullRequestNumber,
  };
  const capturedHeadSha = input.expectedHeadSha;
  const capturedRequiredAgents = [...input.requiredAgents];
  const capturedGetCurrentHead = input.getCurrentHead;
  const capturedReadFixture = input.readFixture;

  try {
    if (capturedGetCurrentHead() !== capturedHeadSha) return unavailable('changed_head');
    const snapshot = await capturedReadFixture({ ...capturedBinding });
    if (capturedGetCurrentHead() !== capturedHeadSha) return unavailable('changed_head');
    if (!snapshot || !sameBinding(capturedBinding, snapshot.binding)) {
      return unavailable('scope_mismatch');
    }
    if (snapshot.complete !== true) return unavailable('partial_inventory');

    const projected = projectResultHistory({
      headSha: capturedHeadSha,
      requiredAgents: capturedRequiredAgents,
      results: snapshot.results,
    });
    return { status: 'available', ...projected };
  } catch {
    return unavailable('read_failed');
  }
}
