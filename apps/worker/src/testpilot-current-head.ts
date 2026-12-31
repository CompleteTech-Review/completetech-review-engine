import type { ChangedFile } from '@ctr/evidence';
import {
  assembleTestpilotHeadEvidence,
  type TestpilotBinding,
  type TestpilotSources,
} from './testpilot-head-evidence.js';

/** Pull request identity and head SHA observed from a trusted current-head reader. */
export interface TestpilotPullRequestBinding extends TestpilotBinding {
  readonly pullRequestNumber: number;
}

export type TestpilotHeadWithheldReason =
  'head_moved' | 'identity_mismatch' | 'head_check_unavailable' | 'invalid_observation';

export type TestpilotHeadEvidence = Awaited<ReturnType<typeof assembleTestpilotHeadEvidence>>;

export type TestpilotCurrentHeadResult =
  | {
      readonly status: 'current';
      readonly binding: TestpilotPullRequestBinding;
      readonly evidence: TestpilotHeadEvidence;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly status: 'withheld';
      readonly binding: TestpilotPullRequestBinding;
      readonly reason: TestpilotHeadWithheldReason;
      readonly evidenceLevel: 'model_inferred';
    };

export type TestpilotCurrentHeadReader = () => Promise<TestpilotPullRequestBinding>;

const VALID_REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u;
const VALID_HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isValidPullRequestBinding(binding: {
  installationId: unknown;
  repositoryId: unknown;
  repository: unknown;
  pullRequestNumber: unknown;
  head: unknown;
}): binding is TestpilotPullRequestBinding {
  return (
    isPositiveSafeInteger(binding.installationId) &&
    isPositiveSafeInteger(binding.repositoryId) &&
    isPositiveSafeInteger(binding.pullRequestNumber) &&
    typeof binding.repository === 'string' &&
    VALID_REPOSITORY.test(binding.repository) &&
    typeof binding.head === 'string' &&
    VALID_HEAD.test(binding.head)
  );
}

export async function checkCurrentHead(
  readCurrentHead: TestpilotCurrentHeadReader,
  expected: TestpilotPullRequestBinding,
): Promise<TestpilotHeadWithheldReason | null> {
  let raw: unknown;
  try {
    raw = await readCurrentHead();
  } catch {
    return 'head_check_unavailable';
  }
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'invalid_observation';
    const record = raw as Record<string, unknown>;
    const observed = {
      installationId: record.installationId,
      repositoryId: record.repositoryId,
      repository: record.repository,
      pullRequestNumber: record.pullRequestNumber,
      head: record.head,
    };
    if (!isValidPullRequestBinding(observed)) return 'invalid_observation';
    if (
      observed.installationId !== expected.installationId ||
      observed.repositoryId !== expected.repositoryId ||
      observed.repository !== expected.repository ||
      observed.pullRequestNumber !== expected.pullRequestNumber
    )
      return 'identity_mismatch';
    if (observed.head !== expected.head) return 'head_moved';
    return null;
  } catch {
    return 'invalid_observation';
  }
}

/**
 * Wraps `assembleTestpilotHeadEvidence` with a pre-collection and post-collection
 * read-only check of the current pull request identity and head SHA.
 *
 * This helper does not authenticate callers, execute tests or create an atomic
 * snapshot across external systems. If the head moves, the pull request identity
 * changes, or either observation fails or is invalid, the combined evidence is
 * withheld without exposing check details or source errors.
 */
export async function assembleCurrentTestpilotHeadEvidence(
  input: TestpilotPullRequestBinding,
  changedFiles: readonly ChangedFile[],
  sources: TestpilotSources,
  readCurrentHead: TestpilotCurrentHeadReader,
): Promise<TestpilotCurrentHeadResult> {
  const expected: TestpilotPullRequestBinding = {
    installationId: input.installationId,
    repositoryId: input.repositoryId,
    repository: input.repository,
    pullRequestNumber: input.pullRequestNumber,
    head: input.head,
  };
  if (!isValidPullRequestBinding(expected)) throw new Error('invalid binding');

  const changes: ChangedFile[] = changedFiles.map((file) => ({
    path: file.path,
    lines: file.lines.map((range) => ({ start: range.start, end: range.end })),
  }));

  const initialFailure = await checkCurrentHead(readCurrentHead, expected);
  if (initialFailure !== null) {
    return {
      status: 'withheld',
      binding: { ...expected },
      reason: initialFailure,
      evidenceLevel: 'model_inferred',
    };
  }

  const evidence = await assembleTestpilotHeadEvidence(
    {
      installationId: expected.installationId,
      repositoryId: expected.repositoryId,
      repository: expected.repository,
      head: expected.head,
    },
    changes,
    sources,
  );

  const finalFailure = await checkCurrentHead(readCurrentHead, expected);
  if (finalFailure !== null) {
    return {
      status: 'withheld',
      binding: { ...expected },
      reason: finalFailure,
      evidenceLevel: 'model_inferred',
    };
  }

  return {
    status: 'current',
    binding: { ...expected },
    evidence,
    evidenceLevel: 'model_inferred',
  };
}
