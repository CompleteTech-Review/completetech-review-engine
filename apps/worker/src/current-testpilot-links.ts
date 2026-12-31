import type { ChangedFile } from '@ctr/evidence';
import {
  attributeTestpilotChecks,
  type TestpilotCheckLinks,
} from './testpilot-check-attribution.js';
import {
  assembleCurrentTestpilotHeadEvidence,
  checkCurrentHead,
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
 * Collects current-head evidence and snapshots independent links. Rechecks the
 * PR identity and head before attributing checks to covered lines.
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
    // Keep the expected identity private and detach reader-owned rows before the last read.
    links = structuredClone(await readLinks({ ...assembled.binding }));
  } catch {
    // Link source failures do not invalidate independently collected coverage.
  }

  const reason = await checkCurrentHead(readCurrentHead, assembled.binding);
  if (reason !== null) {
    return {
      status: 'withheld',
      binding: assembled.binding,
      reason,
      evidenceLevel: 'model_inferred',
    };
  }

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
