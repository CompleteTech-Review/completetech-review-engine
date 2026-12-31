import type { assembleTestpilotHeadEvidence, TestpilotBinding } from './testpilot-head-evidence.js';

export interface TestpilotCheckLink {
  readonly testId: string;
  readonly checkRunId: number;
  readonly appId: number;
}

/** A trusted, independently collected association bound to the admitted repository head. */
export interface TestpilotCheckLinks {
  readonly binding: TestpilotBinding;
  readonly links: readonly TestpilotCheckLink[];
}

type HeadEvidence = Awaited<ReturnType<typeof assembleTestpilotHeadEvidence>>;
type CheckRun = Extract<HeadEvidence['checks'], { status: 'available' }>['runs'][number];
type CheckReference = {
  testId: string;
  checkRunId: number;
  appId: number;
  conclusion: string | null;
};
type CheckAttributionStatus =
  | { status: 'available' }
  | {
      status: 'unavailable';
      reason: 'check_inventory_unavailable' | 'binding_mismatch' | 'invalid_data';
    };

const validId = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const validTestId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u.test(value);

/**
 * Joins coverage identities to an already assembled check inventory using only explicit
 * test ID, run ID and app ID links. Display names and conclusions never create links.
 */
export function attributeTestpilotChecks(evidence: HeadEvidence, source: TestpilotCheckLinks) {
  let checkAttribution: CheckAttributionStatus = { status: 'available' };
  const references = new Map<string, CheckReference>();
  const conflicted = new Set<string>();
  const binding = evidence.binding;
  const sourceBinding = source?.binding;
  if (
    !sourceBinding ||
    sourceBinding.installationId !== binding.installationId ||
    sourceBinding.repositoryId !== binding.repositoryId ||
    sourceBinding.repository !== binding.repository ||
    sourceBinding.head !== binding.head
  ) {
    checkAttribution = { status: 'unavailable', reason: 'binding_mismatch' };
  } else if (evidence.checks.status !== 'available') {
    checkAttribution = { status: 'unavailable', reason: 'check_inventory_unavailable' };
  } else if (!Array.isArray(source.links)) {
    checkAttribution = { status: 'unavailable', reason: 'invalid_data' };
  } else {
    const runs = new Map<string, CheckRun>();
    for (const run of evidence.checks.runs) runs.set(`${run.id}:${run.appId}`, run);
    for (const candidate of source.links as readonly unknown[]) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        checkAttribution = { status: 'unavailable', reason: 'invalid_data' };
        break;
      }
      const link = candidate as Record<string, unknown>;
      if (!validTestId(link.testId) || !validId(link.checkRunId) || !validId(link.appId)) {
        checkAttribution = { status: 'unavailable', reason: 'invalid_data' };
        break;
      }
      const run = runs.get(`${link.checkRunId}:${link.appId}`);
      // A missing run or a wrong app is an unlinked test, never a guessed association.
      if (!run) continue;
      const value: CheckReference = {
        testId: link.testId,
        checkRunId: link.checkRunId,
        appId: link.appId,
        conclusion: run.conclusion,
      };
      const prior = references.get(link.testId);
      if (prior && (prior.checkRunId !== value.checkRunId || prior.appId !== value.appId)) {
        references.delete(link.testId);
        conflicted.add(link.testId);
      } else if (!conflicted.has(link.testId)) references.set(link.testId, value);
    }
  }

  const coverage =
    evidence.coverage.status === 'available'
      ? {
          ...evidence.coverage,
          files: evidence.coverage.files.map((file) => ({
            ...file,
            ranges: file.ranges.map((range) => ({
              ...range,
              checks:
                checkAttribution.status === 'available'
                  ? range.testIds.flatMap((testId) => {
                      const reference = references.get(testId);
                      return reference ? [reference] : [];
                    })
                  : [],
            })),
          })),
        }
      : evidence.coverage;

  return { ...evidence, coverage, checkAttribution };
}
