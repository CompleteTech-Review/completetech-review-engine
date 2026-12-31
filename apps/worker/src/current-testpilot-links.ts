import type { ChangedFile } from '@ctr/evidence';
import {
  attributeTestpilotChecks,
  type TestpilotCheckLinks,
} from './testpilot-check-attribution.js';
import {
  assembleCurrentTestpilotHeadEvidence,
  type TestpilotCurrentHeadReader,
  type TestpilotCurrentHeadResult,
  type TestpilotPullRequestBinding,
} from './testpilot-current-head.js';
import type { TestpilotSources } from './testpilot-head-evidence.js';

export type TestpilotCheckLinkReader = (
  binding: TestpilotPullRequestBinding,
) => Promise<TestpilotCheckLinks>;

type AttributedEvidence = ReturnType<typeof attributeTestpilotChecks>;
export type CurrentTestpilotLinksResult =
  | Extract<TestpilotCurrentHeadResult, { status: 'withheld' }>
  | (Omit<AttributedEvidence, 'checkAttribution'> & {
      readonly status: 'current';
      readonly binding: TestpilotPullRequestBinding;
      readonly checkAttribution:
        | AttributedEvidence['checkAttribution']
        | { readonly status: 'unavailable'; readonly reason: 'links_unavailable' };
    });

/**
 * Collects current-head evidence, joins independently read links, then checks the
 * PR identity and head again after the asynchronous link read.
 */
export async function assembleCurrentTestpilotLinks(
  input: TestpilotPullRequestBinding,
  changedFiles: readonly ChangedFile[],
  sources: TestpilotSources,
  readCurrentHead: TestpilotCurrentHeadReader,
  readLinks: TestpilotCheckLinkReader,
): Promise<CurrentTestpilotLinksResult> {
  const assembled = await assembleCurrentTestpilotHeadEvidence(
    input,
    changedFiles,
    sources,
    readCurrentHead,
  );
  if (assembled.status === 'withheld') return assembled;

  let links: TestpilotCheckLinks | undefined;
  try {
    links = await readLinks(assembled.binding);
  } catch {
    // Link source failures do not invalidate independently collected coverage.
  }

  // The existing wrapper checked immediately before link collection. This final
  // read closes the additional freshness window introduced by reading links.
  let rawObservation: unknown;
  try {
    rawObservation = await readCurrentHead();
  } catch {
    return withheld(assembled.binding, 'head_check_unavailable');
  }
  let observed: TestpilotPullRequestBinding;
  try {
    const raw = rawObservation;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return withheld(assembled.binding, 'invalid_observation');
    const record = raw as Record<string, unknown>;
    if (
      !Number.isSafeInteger(record.installationId) ||
      (record.installationId as number) < 1 ||
      !Number.isSafeInteger(record.repositoryId) ||
      (record.repositoryId as number) < 1 ||
      !Number.isSafeInteger(record.pullRequestNumber) ||
      (record.pullRequestNumber as number) < 1 ||
      typeof record.repository !== 'string' ||
      !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u.test(record.repository) ||
      typeof record.head !== 'string' ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(record.head)
    )
      return withheld(assembled.binding, 'invalid_observation');
    observed = record as unknown as TestpilotPullRequestBinding;
  } catch {
    return withheld(assembled.binding, 'invalid_observation');
  }
  if (
    !observed ||
    observed.installationId !== assembled.binding.installationId ||
    observed.repositoryId !== assembled.binding.repositoryId ||
    observed.repository !== assembled.binding.repository ||
    observed.pullRequestNumber !== assembled.binding.pullRequestNumber
  )
    return withheld(assembled.binding, 'identity_mismatch');
  if (observed.head !== assembled.binding.head) return withheld(assembled.binding, 'head_moved');

  const attributed = attributeTestpilotChecks(
    assembled.evidence,
    links ?? { binding: assembled.binding, links: [] },
  );
  return links
    ? { ...attributed, status: 'current', binding: assembled.binding }
    : {
        ...attributed,
        status: 'current',
        binding: assembled.binding,
        checkAttribution: { status: 'unavailable', reason: 'links_unavailable' },
      };
}

function withheld(
  binding: TestpilotPullRequestBinding,
  reason: 'head_moved' | 'identity_mismatch' | 'head_check_unavailable' | 'invalid_observation',
): Extract<TestpilotCurrentHeadResult, { status: 'withheld' }> {
  return { status: 'withheld', binding, reason, evidenceLevel: 'model_inferred' };
}
