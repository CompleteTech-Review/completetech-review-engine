import { describe, expect, it } from 'vitest';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import { createOpenPrSweep, type SweepHead, type SweepInstallation } from '../src/open-pr-sweep.js';

const installation: SweepInstallation = {
  tenantId: 'tenant-parity',
  installationId: 'installation-parity',
};
const alphaHead: SweepHead = {
  repositoryId: 'repo-alpha',
  pullNumber: 7,
  headSha: 'a'.repeat(40),
};
const betaHead: SweepHead = { ...alphaHead, repositoryId: 'repo-beta' };
const advancedAlphaHead: SweepHead = {
  repositoryId: 'repo-alpha',
  pullNumber: 7,
  headSha: 'b'.repeat(40),
};

type Mode = 'legacy' | 'paged';
type Pass = 0 | 1 | 2 | 3;

function headSet(pass: Pass): SweepHead[] {
  return pass === 0
    ? [alphaHead, betaHead]
    : pass === 1
      ? [alphaHead, betaHead, advancedAlphaHead]
      : pass === 2
        ? [alphaHead, betaHead, advancedAlphaHead]
        : [alphaHead, betaHead, advancedAlphaHead];
}

function identity(head: SweepHead): string {
  return [
    installation.tenantId,
    installation.installationId,
    head.repositoryId,
    head.pullNumber,
    head.headSha,
  ].join('|');
}

function pages<T>(rows: readonly T[], size: number, after: string | null) {
  const offset = after === null ? 0 : Number(after);
  const items = rows.slice(offset, offset + size);
  const nextOffset = offset + items.length;
  return { items, next: nextOffset < rows.length ? String(nextOffset) : null };
}

function createScenario(mode: Mode, pageSize: number, reverse: boolean) {
  const admittedKeys = new Set([identity(alphaHead)]); // independently copied webhook state
  const enqueued: string[][] = [];
  const summaries: RecoverySweepSummary[] = [];
  const histogramSamples: number[] = [];
  const alerts: number[] = [];
  const report = createSweepReporter(
    {
      recordRecoverySweep: (summary) => {
        summaries.push(summary);
        if (summary.evidence === 'complete') histogramSamples.push(summary.missedPullRequests);
      },
    },
    ({ missedPullRequests }) => {
      alerts.push(missedPullRequests);
    },
  );
  let pass: Pass = 0;

  const enqueue = async (_scope: SweepInstallation, head: SweepHead) => {
    const key = identity(head);
    enqueued[pass]!.push(key);
    if (admittedKeys.has(key)) return 'reused' as const;
    admittedKeys.add(key);
    return 'admitted' as const;
  };

  const ports =
    mode === 'legacy'
      ? {
          async *installations() {
            yield installation;
            if (pass === 2) throw new Error('temporary inventory interruption');
          },
          async *openHeads() {
            const rows = headSet(pass);
            if (reverse) rows.reverse();
            yield* rows;
          },
          enqueue,
        }
      : {
          async installationPage(after: string | null) {
            if (pass === 2 && after !== null) throw new Error('temporary inventory interruption');
            return pages([installation], pageSize, after).items.length
              ? { installations: [installation], next: pass === 2 ? 'recovery' : null }
              : { installations: [], next: null };
          },
          async repositoryPage(scope: SweepInstallation, after: string | null) {
            const repositories = reverse
              ? ['repo-empty', 'repo-beta', 'repo-alpha']
              : ['repo-alpha', 'repo-beta', 'repo-empty'];
            const result = pages(repositories, pageSize, after);
            return {
              installationId: scope.installationId,
              repositories: result.items.map((repositoryId) => ({ repositoryId })),
              next: result.next,
            };
          },
          async openHeadPage(
            _scope: SweepInstallation,
            repositoryId: string,
            after: string | null,
          ) {
            const rows = headSet(pass).filter((head) => head.repositoryId === repositoryId);
            if (reverse) rows.reverse();
            const result = pages(rows, pageSize, after);
            return {
              repositoryId,
              heads: result.items.map(({ pullNumber, headSha }) => ({ pullNumber, headSha })),
              next: result.next,
            };
          },
          enqueue,
        };
  const sweep = createOpenPrSweep(ports);

  return {
    async run(nextPass: Pass) {
      pass = nextPass;
      enqueued[pass] = [];
      const result = await sweep.run();
      await report(result);
      return { result, identities: [...enqueued[pass]!].sort() };
    },
    summaries,
    histogramSamples,
    alerts,
  };
}

describe('legacy and paged sweep inventory parity', () => {
  it('preserves admissions, failures, and reporter continuity for equivalent inputs', async () => {
    const legacy = createScenario('legacy', 1, true);
    const pagedOne = createScenario('paged', 1, false);
    const pagedTwo = createScenario('paged', 2, true);

    for (const pass of [0, 1, 2, 3] as const) {
      const [legacyRun, pagedOneRun, pagedTwoRun] = await Promise.all([
        legacy.run(pass),
        pagedOne.run(pass),
        pagedTwo.run(pass),
      ]);
      expect(pagedOneRun).toEqual(legacyRun);
      expect(pagedTwoRun).toEqual(legacyRun);
      if (pass === 0) expect(legacyRun.result).toEqual({ admitted: 1, reused: 1, failed: 0 });
      if (pass === 1) expect(legacyRun.result).toEqual({ admitted: 1, reused: 2, failed: 0 });
      if (pass === 2) expect(legacyRun.result).toEqual({ admitted: 0, reused: 3, failed: 1 });
      if (pass === 3) expect(legacyRun.result).toEqual({ admitted: 0, reused: 3, failed: 0 });
    }

    expect(legacy.summaries).toEqual(pagedOne.summaries);
    expect(legacy.summaries).toEqual(pagedTwo.summaries);
    expect(legacy.histogramSamples).toEqual([1, 1, 0]);
    expect(pagedOne.histogramSamples).toEqual(legacy.histogramSamples);
    expect(pagedTwo.histogramSamples).toEqual(legacy.histogramSamples);
    expect(legacy.summaries).toEqual([
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
      { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
      { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
    ]);
    expect(legacy.alerts).toEqual([1]);
    expect(pagedOne.alerts).toEqual(legacy.alerts);
    expect(pagedTwo.alerts).toEqual(legacy.alerts);
  });
});
