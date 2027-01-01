import {
  captureRequiredAgents,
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

const captureBinding = (value: unknown): ResultHistoryBinding | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as ResultHistoryBinding;
  const tenantId = source.tenantId;
  const repositoryId = source.repositoryId;
  const pullRequestNumber = source.pullRequestNumber;
  if (
    typeof tenantId !== 'string' ||
    tenantId.length === 0 ||
    !Number.isSafeInteger(repositoryId) ||
    repositoryId <= 0 ||
    !Number.isSafeInteger(pullRequestNumber) ||
    pullRequestNumber <= 0
  )
    return undefined;
  return { tenantId, repositoryId, pullRequestNumber };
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
  let capturedBinding: ResultHistoryBinding;
  let capturedHeadSha: string;
  let capturedRequiredAgents: string[];
  let capturedGetCurrentHead: () => string;
  let capturedReadFixture: ReadBoundResultHistoryInput['readFixture'];
  try {
    if (!input) return unavailable('scope_mismatch');
    const binding = captureBinding(input.binding);
    if (!binding) return unavailable('scope_mismatch');
    const expectedHeadSha = input.expectedHeadSha;
    const requiredAgents = captureRequiredAgents(input.requiredAgents);
    const getCurrentHead = input.getCurrentHead;
    const readFixture = input.readFixture;
    if (
      !sha(expectedHeadSha) ||
      !requiredAgents ||
      typeof getCurrentHead !== 'function' ||
      typeof readFixture !== 'function'
    ) {
      return unavailable('scope_mismatch');
    }
    capturedBinding = binding;
    capturedHeadSha = expectedHeadSha;
    capturedRequiredAgents = requiredAgents;
    capturedGetCurrentHead = getCurrentHead;
    capturedReadFixture = readFixture;
  } catch {
    return unavailable('scope_mismatch');
  }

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
