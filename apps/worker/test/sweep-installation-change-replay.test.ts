import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type RepositoryPage,
  type SweepInstallation,
  type SweepResult,
} from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type OpenPrHeadCandidate,
  type PullRequestIdentity,
  type ResolvedHeadSnapshot,
  type ResolvedPullRequest,
} from '../src/sweep-recovery-admission.js';

const tenantId = '00000000-0000-4000-8000-000000000001';
const installationA: SweepInstallation = {
  tenantId,
  installationId: '00000000-0000-4000-8000-0000000000a1',
};
const installationB: SweepInstallation = {
  tenantId,
  installationId: '00000000-0000-4000-8000-0000000000b1',
};

const movedRepositoryId = 'repo-shared-id';
const movedPullNumber = 52;
const movedHeadSha = 'a'.repeat(40);

const unaffectedRepositoryId = 'repo-unaffected';
const unaffectedPullNumber = 19;
const unaffectedHeadSha = 'c'.repeat(40);

const pullRequestA = '00000000-0000-4000-8000-0000000000a2';
const pullRequestB = '00000000-0000-4000-8000-0000000000b2';
const unaffectedPullRequestId = '00000000-0000-4000-8000-0000000000c2';

const snapshotIdA = '00000000-0000-4000-8000-0000000000a3';
const snapshotIdB = '00000000-0000-4000-8000-0000000000b3';
const unaffectedSnapshotId = '00000000-0000-4000-8000-0000000000c3';

const resolvedMovedA: ResolvedPullRequest = Object.freeze({
  tenantId,
  installationId: installationA.installationId,
  repositoryId: movedRepositoryId,
  pullNumber: movedPullNumber,
  headSha: movedHeadSha,
  pullRequestId: pullRequestA,
});

const resolvedMovedB: ResolvedPullRequest = Object.freeze({
  tenantId,
  installationId: installationB.installationId,
  repositoryId: movedRepositoryId,
  pullNumber: movedPullNumber,
  headSha: movedHeadSha,
  pullRequestId: pullRequestB,
});

const resolvedUnaffectedA: ResolvedPullRequest = Object.freeze({
  tenantId,
  installationId: installationA.installationId,
  repositoryId: unaffectedRepositoryId,
  pullNumber: unaffectedPullNumber,
  headSha: unaffectedHeadSha,
  pullRequestId: unaffectedPullRequestId,
});

const snapshotBindingA: ResolvedHeadSnapshot = Object.freeze({
  tenantId,
  installationId: installationA.installationId,
  pullRequestId: pullRequestA,
  headSha: movedHeadSha,
  commitSnapshotId: snapshotIdA,
});

const snapshotBindingB: ResolvedHeadSnapshot = Object.freeze({
  tenantId,
  installationId: installationB.installationId,
  pullRequestId: pullRequestB,
  headSha: movedHeadSha,
  commitSnapshotId: snapshotIdB,
});

const snapshotBindingUnaffectedA: ResolvedHeadSnapshot = Object.freeze({
  tenantId,
  installationId: installationA.installationId,
  pullRequestId: unaffectedPullRequestId,
  headSha: unaffectedHeadSha,
  commitSnapshotId: unaffectedSnapshotId,
});

const explicitSnapshotBindings = new Map<string, ResolvedHeadSnapshot>([
  [snapshotIdA, snapshotBindingA],
  [snapshotIdB, snapshotBindingB],
  [unaffectedSnapshotId, snapshotBindingUnaffectedA],
]);

type StaleMode = 'stale-pull-request' | 'stale-snapshot';

interface LedgerEntry {
  readonly runId: string;
  readonly source: 'sweep' | 'webhook';
  readonly snapshot: ResolvedHeadSnapshot;
}

function createAtomicAdmissionLedger() {
  const runs = new Map<string, LedgerEntry>();
  const admitCalls: Array<{
    readonly source: 'sweep' | 'webhook';
    readonly key: string;
    readonly snapshot: ResolvedHeadSnapshot;
  }> = [];

  async function admit(
    source: 'sweep' | 'webhook',
    processingKey: string,
    snapshot: ResolvedHeadSnapshot,
  ): Promise<{ readonly status: 'admitted' | 'reused'; readonly runId: string }> {
    const binding = explicitSnapshotBindings.get(snapshot.commitSnapshotId);
    if (!binding) {
      throw new Error(`Missing explicit snapshot binding for ${snapshot.commitSnapshotId}`);
    }
    if (
      binding.tenantId !== snapshot.tenantId ||
      binding.installationId !== snapshot.installationId ||
      binding.pullRequestId !== snapshot.pullRequestId ||
      binding.headSha !== snapshot.headSha
    ) {
      throw new Error(`Snapshot binding mismatch for ${snapshot.commitSnapshotId}`);
    }
    if (reviewRunProcessingKey(snapshot) !== processingKey) {
      throw new Error('Processing key mismatch');
    }

    const frozen = Object.freeze({ ...snapshot });
    admitCalls.push({ source, key: processingKey, snapshot: frozen });

    const existing = runs.get(processingKey);
    if (existing) {
      return { status: 'reused', runId: existing.runId };
    }
    const runId = `run-${runs.size + 1}`;
    runs.set(processingKey, { runId, source, snapshot: frozen });
    return { status: 'admitted', runId };
  }

  return {
    runs,
    admitCalls,
    admitFromSweep: (key: string, snapshot: ResolvedHeadSnapshot) => admit('sweep', key, snapshot),
    admitFromWebhook: (snapshot: ResolvedHeadSnapshot) =>
      admit('webhook', reviewRunProcessingKey(snapshot), snapshot),
  };
}

function isMovedUnder(installation: PullRequestIdentity, target: SweepInstallation): boolean {
  return (
    installation.tenantId === target.tenantId &&
    installation.installationId === target.installationId &&
    installation.repositoryId === movedRepositoryId &&
    installation.pullNumber === movedPullNumber &&
    installation.headSha === movedHeadSha
  );
}

function isUnaffectedUnderA(identity: PullRequestIdentity): boolean {
  return (
    identity.tenantId === installationA.tenantId &&
    identity.installationId === installationA.installationId &&
    identity.repositoryId === unaffectedRepositoryId &&
    identity.pullNumber === unaffectedPullNumber &&
    identity.headSha === unaffectedHeadSha
  );
}

async function runScheduledReplay(options: {
  readonly staleMode: StaleMode;
  readonly webhookBeforeCorrectB: boolean;
}) {
  vi.useFakeTimers();
  const intervalMs = 1_000;
  const ledger = createAtomicAdmissionLedger();
  const lookupCalls: Array<{ readonly sweep: number; readonly identity: PullRequestIdentity }> = [];
  const snapshotCalls: Array<{ readonly sweep: number; readonly head: OpenPrHeadCandidate }> = [];
  const results: SweepResult[] = [];
  const reportErrors: unknown[] = [];

  let activeSweep = 0;
  let movedToB = false;
  let injectStaleNext = false;

  const enqueue = createSweepRecoveryEnqueue({
    resolvePullRequest: async (identity) => {
      lookupCalls.push({ sweep: activeSweep, identity: { ...identity } });
      if (isUnaffectedUnderA(identity)) return resolvedUnaffectedA;
      if (isMovedUnder(identity, installationA)) return resolvedMovedA;
      if (isMovedUnder(identity, installationB)) {
        if (injectStaleNext && options.staleMode === 'stale-pull-request') {
          return resolvedMovedA;
        }
        return resolvedMovedB;
      }
      return undefined;
    },
    resolveSnapshot: async (head) => {
      snapshotCalls.push({ sweep: activeSweep, head: { ...head } });
      if (head.pullRequestId === unaffectedPullRequestId) return snapshotBindingUnaffectedA;
      if (head.pullRequestId === pullRequestA) return snapshotBindingA;
      if (head.pullRequestId === pullRequestB) {
        if (injectStaleNext && options.staleMode === 'stale-snapshot') {
          return snapshotBindingA;
        }
        return snapshotBindingB;
      }
      return undefined;
    },
    admitOnce: ledger.admitFromSweep,
  });

  const sweep = createOpenPrSweep({
    installationPage: async () => ({
      installations: [installationA, installationB],
      next: null,
    }),
    repositoryPage: async (installation): Promise<RepositoryPage> => {
      if (installation.installationId === installationA.installationId) {
        return {
          installationId: installation.installationId,
          repositories: movedToB
            ? [{ repositoryId: unaffectedRepositoryId }]
            : [{ repositoryId: movedRepositoryId }, { repositoryId: unaffectedRepositoryId }],
          next: null,
        };
      }
      return {
        installationId: installation.installationId,
        repositories: movedToB ? [{ repositoryId: movedRepositoryId }] : [],
        next: null,
      };
    },
    openHeadPage: async (_installation, repositoryId): Promise<OpenHeadPage> => {
      if (repositoryId === movedRepositoryId) {
        return {
          repositoryId,
          heads: [{ pullNumber: movedPullNumber, headSha: movedHeadSha }],
          next: null,
        };
      }
      return {
        repositoryId,
        heads: [{ pullNumber: unaffectedPullNumber, headSha: unaffectedHeadSha }],
        next: null,
      };
    },
    enqueue,
  });

  const stop = sweep.schedule(
    intervalMs,
    (result) => {
      results.push(result);
    },
    (_result, error) => {
      reportErrors.push(error);
    },
  );

  try {
    // Sweep 1: moved and unaffected repositories share installation A's page.
    activeSweep = 1;
    await vi.advanceTimersByTimeAsync(intervalMs);

    // Supplied inventory transition: repository leaves installation A and appears in installation B.
    movedToB = true;
    injectStaleNext = true;

    // Sweep 2: replay a stale lookup or stale snapshot under installation B.
    activeSweep = 2;
    await vi.advanceTimersByTimeAsync(intervalMs);

    injectStaleNext = false;
    let webhookReceipt: { readonly status: 'admitted' | 'reused'; readonly runId: string } | null =
      null;
    if (options.webhookBeforeCorrectB) {
      webhookReceipt = await ledger.admitFromWebhook(snapshotBindingB);
    }

    // Sweep 3: correct resolution under installation B.
    activeSweep = 3;
    await vi.advanceTimersByTimeAsync(intervalMs);

    // Sweep 4: repeated scheduled sweep reuses all admitted runs.
    activeSweep = 4;
    await vi.advanceTimersByTimeAsync(intervalMs);

    return { ledger, lookupCalls, snapshotCalls, results, reportErrors, webhookReceipt };
  } finally {
    stop();
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe('sweep recovery across supplied installation inventory change', () => {
  const keyA = reviewRunProcessingKey(snapshotBindingA);
  const keyB = reviewRunProcessingKey(snapshotBindingB);
  const keyUnaffected = reviewRunProcessingKey(snapshotBindingUnaffectedA);

  it('uses distinct processing keys for the old and new installation bindings', () => {
    expect(keyA).not.toBe(keyB);
    expect(keyUnaffected).not.toBe(keyA);
    expect(keyUnaffected).not.toBe(keyB);
  });

  it.each([
    ['stale pull request resolution', 'stale-pull-request'],
    ['stale snapshot resolution', 'stale-snapshot'],
  ] as const)(
    'rejects %s before admission and admits the new installation under its own key',
    async (_label, staleMode) => {
      const scenario = await runScheduledReplay({ staleMode, webhookBeforeCorrectB: false });

      expect(scenario.reportErrors).toEqual([]);
      expect(scenario.results).toEqual([
        { admitted: 2, reused: 0, failed: 0 },
        { admitted: 0, reused: 1, failed: 1 },
        { admitted: 1, reused: 1, failed: 0 },
        { admitted: 0, reused: 2, failed: 0 },
      ]);

      const sweep2Lookups = scenario.lookupCalls.filter((call) => call.sweep === 2);
      expect(sweep2Lookups).toEqual([
        {
          sweep: 2,
          identity: {
            ...installationA,
            repositoryId: unaffectedRepositoryId,
            pullNumber: unaffectedPullNumber,
            headSha: unaffectedHeadSha,
          },
        },
        {
          sweep: 2,
          identity: {
            ...installationB,
            repositoryId: movedRepositoryId,
            pullNumber: movedPullNumber,
            headSha: movedHeadSha,
          },
        },
      ]);

      const sweep2Snapshots = scenario.snapshotCalls.filter((call) => call.sweep === 2);
      if (staleMode === 'stale-pull-request') {
        expect(sweep2Snapshots).toEqual([
          {
            sweep: 2,
            head: {
              ...installationA,
              pullRequestId: unaffectedPullRequestId,
              headSha: unaffectedHeadSha,
            },
          },
        ]);
      } else {
        expect(sweep2Snapshots).toEqual([
          {
            sweep: 2,
            head: {
              ...installationA,
              pullRequestId: unaffectedPullRequestId,
              headSha: unaffectedHeadSha,
            },
          },
          {
            sweep: 2,
            head: {
              ...installationB,
              pullRequestId: pullRequestB,
              headSha: movedHeadSha,
            },
          },
        ]);
      }

      const sweep2AdmitCalls = scenario.ledger.admitCalls.filter(
        (call) => call.source === 'sweep' && call.key === keyB,
      );
      expect(sweep2AdmitCalls).toHaveLength(2);

      // Total admission calls: sweep 1 (A, unaffected), sweep 2 (unaffected),
      // sweep 3 (unaffected, B), sweep 4 (unaffected, B).
      expect(scenario.ledger.admitCalls).toHaveLength(7);
      expect(scenario.ledger.runs.size).toBe(3);
      expect(scenario.ledger.runs.get(keyA)?.snapshot).toEqual(snapshotBindingA);
      expect(scenario.ledger.runs.get(keyA)?.source).toBe('sweep');
      expect(scenario.ledger.runs.get(keyUnaffected)?.snapshot).toEqual(snapshotBindingUnaffectedA);
      expect(scenario.ledger.runs.get(keyUnaffected)?.source).toBe('sweep');
      expect(scenario.ledger.runs.get(keyB)?.snapshot).toEqual(snapshotBindingB);
      expect(scenario.ledger.runs.get(keyB)?.source).toBe('sweep');
    },
  );

  it.each([
    ['stale pull request resolution', 'stale-pull-request'],
    ['stale snapshot resolution', 'stale-snapshot'],
  ] as const)(
    'reuses an already admitted webhook run under the new installation after %s',
    async (_label, staleMode) => {
      const scenario = await runScheduledReplay({ staleMode, webhookBeforeCorrectB: true });

      expect(scenario.reportErrors).toEqual([]);
      expect(scenario.webhookReceipt).toEqual({ status: 'admitted', runId: 'run-3' });
      expect(scenario.results).toEqual([
        { admitted: 2, reused: 0, failed: 0 },
        { admitted: 0, reused: 1, failed: 1 },
        { admitted: 0, reused: 2, failed: 0 },
        { admitted: 0, reused: 2, failed: 0 },
      ]);

      expect(scenario.ledger.runs.size).toBe(3);
      expect(scenario.ledger.runs.get(keyA)?.source).toBe('sweep');
      expect(scenario.ledger.runs.get(keyA)?.snapshot).toEqual(snapshotBindingA);
      expect(scenario.ledger.runs.get(keyUnaffected)?.source).toBe('sweep');
      expect(scenario.ledger.runs.get(keyUnaffected)?.snapshot).toEqual(snapshotBindingUnaffectedA);
      expect(scenario.ledger.runs.get(keyB)).toEqual({
        runId: 'run-3',
        source: 'webhook',
        snapshot: snapshotBindingB,
      });
    },
  );
});
