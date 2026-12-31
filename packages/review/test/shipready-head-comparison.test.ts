import { describe, expect, it, vi } from 'vitest';
import {
  compareRequiredChecksAcrossHeads,
  type ShipReadyHeadSnapshot,
} from '../src/shipready-head-comparison.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type {
  ShipReadyRuleRevalidationReaders,
  ShipReadyRuleSnapshot,
} from '../src/shipready-rule-revalidation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';

const beforeHeadSha = 'a'.repeat(40);
const afterHeadSha = 'b'.repeat(40);

const beforeBinding: ShipReadyCheckBinding = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
  headSha: beforeHeadSha,
};

const afterBinding: ShipReadyCheckBinding = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
  headSha: afterHeadSha,
};

const verifyRequirement = {
  context: 'verify',
  integrationId: 10,
  rulesetId: 3,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};

const lintRequirement = {
  context: 'lint',
  integrationId: 11,
  rulesetId: 4,
  rulesetSourceType: 'Organization',
  rulesetSource: 'org',
};

const buildAppARequirement = {
  context: 'build',
  integrationId: 20,
  rulesetId: 5,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};

const buildAppBRequirement = {
  context: 'build',
  integrationId: 21,
  rulesetId: 5,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};

function makeRun(
  overrides: Partial<CheckInventory['runs'][number]> & {
    id: number;
    appId: number;
    name: string;
    headSha: string;
  },
): CheckInventory['runs'][number] {
  return {
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function rulesSnapshot(
  requirements: BaseBranchRulesProjection['requirements'],
  binding: ShipReadyCheckBinding = beforeBinding,
): ShipReadyRuleSnapshot {
  return {
    complete: true,
    value: {
      repositoryId: binding.repositoryId,
      baseBranch: binding.baseBranch,
      requirements,
    },
  };
}

function checksSnapshot(
  binding: ShipReadyCheckBinding,
  runs: CheckInventory['runs'],
): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs,
  };
}

function createSnapshot(
  binding: ShipReadyCheckBinding,
  requirements: BaseBranchRulesProjection['requirements'],
  runs: CheckInventory['runs'],
  readerOverrides: Partial<ShipReadyRuleRevalidationReaders> = {},
): ShipReadyHeadSnapshot {
  return {
    binding,
    readers: {
      readBinding: vi.fn(readerOverrides.readBinding ?? (async () => ({ ...binding }))),
      readRules: vi.fn(
        readerOverrides.readRules ?? (async () => rulesSnapshot(requirements, binding)),
      ),
      readChecks: vi.fn(readerOverrides.readChecks ?? (async () => checksSnapshot(binding, runs))),
    },
  };
}

describe('compareRequiredChecksAcrossHeads', () => {
  it('reports a newly failing check without adding a merge verdict', async () => {
    const before = createSnapshot(
      beforeBinding,
      [verifyRequirement, lintRequirement],
      [
        makeRun({ id: 1, appId: 10, name: 'verify', headSha: beforeHeadSha }),
        makeRun({ id: 2, appId: 11, name: 'lint', headSha: beforeHeadSha }),
      ],
    );
    const after = createSnapshot(
      afterBinding,
      [verifyRequirement, lintRequirement],
      [
        makeRun({
          id: 3,
          appId: 10,
          name: 'verify',
          headSha: afterHeadSha,
          conclusion: 'failure',
        }),
        makeRun({ id: 4, appId: 11, name: 'lint', headSha: afterHeadSha }),
      ],
    );

    const result = await compareRequiredChecksAcrossHeads(before, after);

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.before.status).toBe('ready');
    expect(result.after.status).toBe('blocked');
    expect(result.changed).toEqual([
      {
        requirement: verifyRequirement,
        beforeStatus: 'passed',
        afterStatus: 'failed',
      },
    ]);
    expect(result.unchanged).toEqual([{ requirement: lintRequirement, status: 'passed' }]);
    expect(result.newlyRequired).toEqual([]);
    expect(result.retired).toEqual([]);
    expect('verdict' in result).toBe(false);
    expect('approved' in result).toBe(false);
    expect(before.readers.readBinding).toHaveBeenCalledTimes(2);
    expect(before.readers.readRules).toHaveBeenCalledTimes(2);
    expect(before.readers.readChecks).toHaveBeenCalledTimes(1);
    expect(after.readers.readBinding).toHaveBeenCalledTimes(2);
    expect(after.readers.readRules).toHaveBeenCalledTimes(2);
    expect(after.readers.readChecks).toHaveBeenCalledTimes(1);
  });

  it('reports pending to success as a changed outcome', async () => {
    const before = createSnapshot(
      beforeBinding,
      [verifyRequirement],
      [
        makeRun({
          id: 1,
          appId: 10,
          name: 'verify',
          headSha: beforeHeadSha,
          status: 'in_progress',
          conclusion: null,
        }),
      ],
    );
    const after = createSnapshot(
      afterBinding,
      [verifyRequirement],
      [makeRun({ id: 2, appId: 10, name: 'verify', headSha: afterHeadSha })],
    );

    const result = await compareRequiredChecksAcrossHeads(before, after);

    expect(result).toEqual({
      status: 'compared',
      before: {
        status: 'pending',
        checks: [{ requirement: verifyRequirement, status: 'pending' }],
      },
      after: {
        status: 'ready',
        checks: [{ requirement: verifyRequirement, status: 'passed' }],
      },
      unchanged: [],
      changed: [
        {
          requirement: verifyRequirement,
          beforeStatus: 'pending',
          afterStatus: 'passed',
        },
      ],
      newlyRequired: [],
      retired: [],
    });
  });

  it('distinguishes a renamed context as retired and newly required rather than changed or passed', async () => {
    const renamedRequirement = { ...verifyRequirement, context: 'verify-v2' };
    const before = createSnapshot(
      beforeBinding,
      [verifyRequirement],
      [
        makeRun({
          id: 1,
          appId: 10,
          name: 'verify',
          headSha: beforeHeadSha,
          conclusion: 'failure',
        }),
      ],
    );
    const after = createSnapshot(
      afterBinding,
      [renamedRequirement],
      [makeRun({ id: 2, appId: 10, name: 'verify-v2', headSha: afterHeadSha })],
    );

    const result = await compareRequiredChecksAcrossHeads(before, after);

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.changed).toEqual([]);
    expect(result.unchanged).toEqual([]);
    expect(result.retired).toEqual([{ requirement: verifyRequirement, status: 'failed' }]);
    expect(result.newlyRequired).toEqual([{ requirement: renamedRequirement, status: 'passed' }]);
  });

  it('never treats a retired check as a pass', async () => {
    const before = createSnapshot(
      beforeBinding,
      [verifyRequirement, lintRequirement],
      [
        makeRun({
          id: 1,
          appId: 10,
          name: 'verify',
          headSha: beforeHeadSha,
          conclusion: 'failure',
        }),
        makeRun({ id: 2, appId: 11, name: 'lint', headSha: beforeHeadSha }),
      ],
    );
    const after = createSnapshot(
      afterBinding,
      [lintRequirement],
      [makeRun({ id: 3, appId: 11, name: 'lint', headSha: afterHeadSha })],
    );

    const result = await compareRequiredChecksAcrossHeads(before, after);

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.changed).toEqual([]);
    expect(result.unchanged).toEqual([{ requirement: lintRequirement, status: 'passed' }]);
    expect(result.newlyRequired).toEqual([]);
    expect(result.retired).toEqual([{ requirement: verifyRequirement, status: 'failed' }]);
  });

  it('pairs app-specific requirements sharing the same context name independently', async () => {
    const before = createSnapshot(
      beforeBinding,
      [buildAppARequirement, buildAppBRequirement],
      [
        makeRun({ id: 1, appId: 20, name: 'build', headSha: beforeHeadSha }),
        makeRun({
          id: 2,
          appId: 21,
          name: 'build',
          headSha: beforeHeadSha,
          status: 'queued',
          conclusion: null,
        }),
      ],
    );
    const after = createSnapshot(
      afterBinding,
      [buildAppBRequirement, buildAppARequirement],
      [
        makeRun({
          id: 3,
          appId: 20,
          name: 'build',
          headSha: afterHeadSha,
          conclusion: 'failure',
        }),
        makeRun({ id: 4, appId: 21, name: 'build', headSha: afterHeadSha }),
      ],
    );

    const result = await compareRequiredChecksAcrossHeads(before, after);

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.unchanged).toEqual([]);
    expect(result.newlyRequired).toEqual([]);
    expect(result.retired).toEqual([]);
    expect(result.changed).toEqual([
      {
        requirement: buildAppARequirement,
        beforeStatus: 'passed',
        afterStatus: 'failed',
      },
      {
        requirement: buildAppBRequirement,
        beforeStatus: 'pending',
        afterStatus: 'passed',
      },
    ]);
  });

  it('pairs requirements by full ruleset provenance identity', async () => {
    const otherRulesetRequirement = {
      ...verifyRequirement,
      rulesetId: 99,
      rulesetSourceType: 'Organization',
      rulesetSource: 'org',
    };
    const before = createSnapshot(
      beforeBinding,
      [verifyRequirement],
      [makeRun({ id: 1, appId: 10, name: 'verify', headSha: beforeHeadSha })],
    );
    const after = createSnapshot(
      afterBinding,
      [otherRulesetRequirement],
      [makeRun({ id: 2, appId: 10, name: 'verify', headSha: afterHeadSha })],
    );

    const result = await compareRequiredChecksAcrossHeads(before, after);

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.changed).toEqual([]);
    expect(result.unchanged).toEqual([]);
    expect(result.retired).toEqual([{ requirement: verifyRequirement, status: 'passed' }]);
    expect(result.newlyRequired).toEqual([
      { requirement: otherRulesetRequirement, status: 'passed' },
    ]);
  });

  it('ignores reordered rules and produces deterministic inventory order', async () => {
    const before = createSnapshot(
      beforeBinding,
      [verifyRequirement, lintRequirement],
      [
        makeRun({ id: 1, appId: 10, name: 'verify', headSha: beforeHeadSha }),
        makeRun({ id: 2, appId: 11, name: 'lint', headSha: beforeHeadSha }),
      ],
    );
    const after = createSnapshot(
      afterBinding,
      [lintRequirement, verifyRequirement],
      [
        makeRun({ id: 3, appId: 11, name: 'lint', headSha: afterHeadSha }),
        makeRun({ id: 4, appId: 10, name: 'verify', headSha: afterHeadSha }),
      ],
    );

    const result = await compareRequiredChecksAcrossHeads(before, after);

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.changed).toEqual([]);
    expect(result.newlyRequired).toEqual([]);
    expect(result.retired).toEqual([]);
    expect(result.unchanged).toEqual([
      { requirement: lintRequirement, status: 'passed' },
      { requirement: verifyRequirement, status: 'passed' },
    ]);
  });

  it('tracks duplicate requirement multiplicity changes separately', async () => {
    const before = createSnapshot(
      beforeBinding,
      [verifyRequirement, verifyRequirement],
      [makeRun({ id: 1, appId: 10, name: 'verify', headSha: beforeHeadSha })],
    );
    const after = createSnapshot(
      afterBinding,
      [verifyRequirement],
      [makeRun({ id: 2, appId: 10, name: 'verify', headSha: afterHeadSha })],
    );

    const result = await compareRequiredChecksAcrossHeads(before, after);

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.unchanged).toEqual([{ requirement: verifyRequirement, status: 'passed' }]);
    expect(result.retired).toEqual([{ requirement: verifyRequirement, status: 'passed' }]);
    expect(result.newlyRequired).toEqual([]);
    expect(result.changed).toEqual([]);
  });

  it('withholds comparison when a push changes headSha during either read', async () => {
    const pushedBefore = createSnapshot(
      beforeBinding,
      [verifyRequirement],
      [makeRun({ id: 1, appId: 10, name: 'verify', headSha: beforeHeadSha })],
      {
        readBinding: vi
          .fn()
          .mockResolvedValueOnce({ ...beforeBinding })
          .mockResolvedValueOnce({ ...beforeBinding, headSha: 'c'.repeat(40) }),
      },
    );
    const cleanAfter = createSnapshot(
      afterBinding,
      [verifyRequirement],
      [makeRun({ id: 2, appId: 10, name: 'verify', headSha: afterHeadSha })],
    );

    const resultBeforePush = await compareRequiredChecksAcrossHeads(pushedBefore, cleanAfter);
    expect(resultBeforePush).toEqual({
      status: 'withheld',
      reason: 'unknown_assessment',
      before: { status: 'unknown', checks: [] },
      after: {
        status: 'ready',
        checks: [{ requirement: verifyRequirement, status: 'passed' }],
      },
    });

    const cleanBefore = createSnapshot(
      beforeBinding,
      [verifyRequirement],
      [makeRun({ id: 3, appId: 10, name: 'verify', headSha: beforeHeadSha })],
    );
    const pushedAfter = createSnapshot(
      afterBinding,
      [verifyRequirement],
      [makeRun({ id: 4, appId: 10, name: 'verify', headSha: afterHeadSha })],
      {
        readBinding: vi
          .fn()
          .mockResolvedValueOnce({ ...afterBinding })
          .mockResolvedValueOnce({ ...afterBinding, headSha: 'd'.repeat(40) }),
      },
    );

    const resultAfterPush = await compareRequiredChecksAcrossHeads(cleanBefore, pushedAfter);
    expect(resultAfterPush).toEqual({
      status: 'withheld',
      reason: 'unknown_assessment',
      before: {
        status: 'ready',
        checks: [{ requirement: verifyRequirement, status: 'passed' }],
      },
      after: { status: 'unknown', checks: [] },
    });
  });

  it('withholds comparison when any reader rejects', async () => {
    const before = createSnapshot(
      beforeBinding,
      [verifyRequirement],
      [makeRun({ id: 1, appId: 10, name: 'verify', headSha: beforeHeadSha })],
    );
    const rejectedAfter = createSnapshot(
      afterBinding,
      [verifyRequirement],
      [makeRun({ id: 2, appId: 10, name: 'verify', headSha: afterHeadSha })],
      {
        readChecks: vi.fn().mockRejectedValueOnce(new Error('checks API failed')),
      },
    );

    const result = await compareRequiredChecksAcrossHeads(before, rejectedAfter);
    expect(result).toEqual({
      status: 'withheld',
      reason: 'unknown_assessment',
      before: {
        status: 'ready',
        checks: [{ requirement: verifyRequirement, status: 'passed' }],
      },
      after: { status: 'unknown', checks: [] },
    });
  });

  it('withholds comparison when repository, installation, or base branch differ without calling readers', async () => {
    const mismatches: ShipReadyCheckBinding[] = [
      { ...afterBinding, repositoryId: 999 },
      { ...afterBinding, installationId: 999 },
      { ...afterBinding, baseBranch: 'release' },
    ];

    for (const mismatchedAfter of mismatches) {
      const before = createSnapshot(
        beforeBinding,
        [verifyRequirement],
        [makeRun({ id: 1, appId: 10, name: 'verify', headSha: beforeHeadSha })],
      );
      const after = createSnapshot(
        mismatchedAfter,
        [verifyRequirement],
        [makeRun({ id: 2, appId: 10, name: 'verify', headSha: afterHeadSha })],
      );

      const result = await compareRequiredChecksAcrossHeads(before, after);

      expect(result).toEqual({
        status: 'withheld',
        reason: 'scope_mismatch',
        before: { status: 'unknown', checks: [] },
        after: { status: 'unknown', checks: [] },
      });
      expect(before.readers.readBinding).not.toHaveBeenCalled();
      expect(before.readers.readRules).not.toHaveBeenCalled();
      expect(before.readers.readChecks).not.toHaveBeenCalled();
      expect(after.readers.readBinding).not.toHaveBeenCalled();
      expect(after.readers.readRules).not.toHaveBeenCalled();
      expect(after.readers.readChecks).not.toHaveBeenCalled();
    }
  });

  it('withholds comparison when either snapshot rules read is incomplete', async () => {
    const before = createSnapshot(
      beforeBinding,
      [verifyRequirement],
      [makeRun({ id: 1, appId: 10, name: 'verify', headSha: beforeHeadSha })],
      {
        readRules: vi.fn().mockResolvedValueOnce({ complete: false }),
      },
    );
    const after = createSnapshot(
      afterBinding,
      [verifyRequirement],
      [makeRun({ id: 2, appId: 10, name: 'verify', headSha: afterHeadSha })],
    );

    const result = await compareRequiredChecksAcrossHeads(before, after);
    expect(result).toEqual({
      status: 'withheld',
      reason: 'unknown_assessment',
      before: { status: 'unknown', checks: [] },
      after: {
        status: 'ready',
        checks: [{ requirement: verifyRequirement, status: 'passed' }],
      },
    });
  });
});
