import { describe, expect, it } from 'vitest';
import {
  BORG_PRUNE_COVERAGE_VERSION,
  reviewBorgPruneCoverage,
  type BorgArchiveSeries,
  type BorgPruneCoverageInput,
  type BorgPruneRevision,
  type BorgPruneRule,
  type BorgPruneRuleMembership,
} from '../src/borg-prune-coverage.js';

const series = (
  seriesId: string,
  repository: string,
  archiveName: string,
  line = 1,
): BorgArchiveSeries => ({
  seriesId,
  repository,
  archiveName,
  source: { file: 'borgmatic.yaml', line },
});

const rule = (ruleId: string, repository: string, line = 10): BorgPruneRule => ({
  ruleId,
  repository,
  source: { file: 'borgmatic.yaml', line },
});

const member = (
  ruleId: string,
  seriesId: string,
  selection: 'included' | 'excluded' | 'unknown',
  line = 20,
): BorgPruneRuleMembership => ({
  ruleId,
  seriesId,
  selection,
  source: { file: 'selection.json', line },
});

const revision = (overrides: Partial<BorgPruneRevision> = {}): BorgPruneRevision => ({
  inventoryComplete: true,
  selectionComplete: true,
  series: [],
  rules: [],
  memberships: [],
  ...overrides,
});

const review = (input: BorgPruneCoverageInput) => reviewBorgPruneCoverage(input);

describe('reviewBorgPruneCoverage', () => {
  it('identifies loss of the final applicable retention rule distinct from series removal', () => {
    const report = review({
      base: revision({
        series: [series('app-db', 'repo-a', 'pg-daily', 1), series('logs', 'repo-a', 'logs', 2)],
        rules: [rule('prune-main', 'repo-a', 10)],
        memberships: [
          member('prune-main', 'app-db', 'included'),
          member('prune-main', 'logs', 'included'),
        ],
      }),
      head: revision({
        series: [series('app-db', 'repo-a', 'pg-daily', 1)],
        rules: [rule('prune-main', 'repo-a', 10)],
        memberships: [member('prune-main', 'app-db', 'excluded')],
      }),
    });

    expect(report.checkerVersion).toBe(BORG_PRUNE_COVERAGE_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');

    expect(report.finalRuleLosses.map((item) => item.seriesId)).toEqual(['app-db']);
    expect(report.removedSeries.map((item) => item.seriesId)).toEqual(['logs']);
    expect(report.uncertainSeries).toEqual([]);

    const appDb = report.assessments.find((item) => item.seriesId === 'app-db');
    expect(appDb).toMatchObject({
      change: 'final-rule-lost',
      baseStatus: 'covered',
      headStatus: 'uncovered',
      baseCoveringRuleIds: ['prune-main'],
      headCoveringRuleIds: [],
      lostRuleIds: ['prune-main'],
      headExcludedRuleIds: ['prune-main'],
      evidenceLevel: 'model_inferred',
    });

    const logs = report.assessments.find((item) => item.seriesId === 'logs');
    expect(logs).toMatchObject({
      change: 'series-removed',
      baseStatus: 'covered',
      headStatus: 'absent',
      evidenceLevel: 'model_inferred',
    });
  });

  it('handles overlapping rules without falsely flagging final-rule-lost until the last rule drops', () => {
    const partialDrop = review({
      base: revision({
        series: [series('app-db', 'repo-a', 'pg', 1)],
        rules: [rule('rule-alpha', 'repo-a', 10), rule('rule-beta', 'repo-a', 11)],
        memberships: [
          member('rule-alpha', 'app-db', 'included'),
          member('rule-beta', 'app-db', 'included'),
        ],
      }),
      head: revision({
        series: [series('app-db', 'repo-a', 'pg', 1)],
        rules: [rule('rule-alpha', 'repo-a', 10), rule('rule-beta', 'repo-a', 11)],
        memberships: [
          member('rule-alpha', 'app-db', 'excluded'),
          member('rule-beta', 'app-db', 'included'),
        ],
      }),
    });

    expect(partialDrop.finalRuleLosses).toEqual([]);
    expect(partialDrop.assessments[0]).toMatchObject({
      change: 'rule-reduced',
      baseStatus: 'covered',
      headStatus: 'covered',
      baseCoveringRuleIds: ['rule-alpha', 'rule-beta'],
      headCoveringRuleIds: ['rule-beta'],
      lostRuleIds: ['rule-alpha'],
      headExcludedRuleIds: ['rule-alpha'],
    });

    const lastDrop = review({
      base: revision({
        series: [series('app-db', 'repo-a', 'pg', 1)],
        rules: [rule('rule-beta', 'repo-a', 11)],
        memberships: [member('rule-beta', 'app-db', 'included')],
      }),
      head: revision({
        series: [series('app-db', 'repo-a', 'pg', 1)],
        rules: [rule('rule-beta', 'repo-a', 11)],
        memberships: [member('rule-beta', 'app-db', 'excluded')],
      }),
    });

    expect(lastDrop.finalRuleLosses.map((item) => item.seriesId)).toEqual(['app-db']);
    expect(lastDrop.assessments[0]?.change).toBe('final-rule-lost');

    const replacement = review({
      base: revision({
        series: [series('app-db', 'repo-a', 'pg', 1)],
        rules: [
          rule('rule-alpha', 'repo-a', 10),
          rule('rule-beta', 'repo-a', 11),
          rule('rule-gamma', 'repo-a', 12),
        ],
        memberships: [
          member('rule-alpha', 'app-db', 'included'),
          member('rule-beta', 'app-db', 'included'),
          member('rule-gamma', 'app-db', 'excluded'),
        ],
      }),
      head: revision({
        series: [series('app-db', 'repo-a', 'pg', 1)],
        rules: [
          rule('rule-alpha', 'repo-a', 10),
          rule('rule-beta', 'repo-a', 11),
          rule('rule-gamma', 'repo-a', 12),
        ],
        memberships: [
          member('rule-alpha', 'app-db', 'excluded'),
          member('rule-beta', 'app-db', 'included'),
          member('rule-gamma', 'app-db', 'included'),
        ],
      }),
    });

    expect(replacement.assessments[0]).toMatchObject({
      change: 'rule-reduced',
      baseCoveringRuleIds: ['rule-alpha', 'rule-beta'],
      headCoveringRuleIds: ['rule-beta', 'rule-gamma'],
      lostRuleIds: ['rule-alpha'],
      addedRuleIds: ['rule-gamma'],
    });
  });

  it('keeps identical archive names in different repositories strictly isolated', () => {
    const report = review({
      base: revision({
        series: [series('s-a', 'repo-a', 'daily', 1), series('s-b', 'repo-b', 'daily', 2)],
        rules: [rule('r-a', 'repo-a', 10), rule('r-b', 'repo-b', 11)],
        memberships: [member('r-a', 's-a', 'included'), member('r-b', 's-b', 'included')],
      }),
      head: revision({
        series: [series('s-a', 'repo-a', 'daily', 1), series('s-b', 'repo-b', 'daily', 2)],
        rules: [rule('r-a', 'repo-a', 10), rule('r-b', 'repo-b', 11)],
        memberships: [
          member('r-a', 's-a', 'included'),
          member('r-a', 's-b', 'included'),
          member('r-b', 's-b', 'excluded'),
        ],
      }),
    });

    const repoA = report.assessments.find((item) => item.seriesId === 's-a');
    const repoB = report.assessments.find((item) => item.seriesId === 's-b');

    expect(repoA).toMatchObject({
      change: 'covered',
      headStatus: 'covered',
      headCoveringRuleIds: ['r-a'],
    });
    expect(repoB).toMatchObject({
      change: 'unknown',
      headStatus: 'unknown',
      headCoveringRuleIds: [],
      uncertaintyReasons: ['cross-repository-membership'],
    });
    expect(report.finalRuleLosses).toEqual([]);
    expect(report.unknownSelections).toContainEqual({
      revision: 'head',
      ruleId: 'r-a',
      seriesId: 's-b',
      reason: 'cross-repository-membership',
    });
  });

  it('tracks a moved series across repositories and archive names by stable seriesId', () => {
    const coveredMove = review({
      base: revision({
        series: [series('billing-db', 'repo-old', 'billing', 1)],
        rules: [rule('r-old', 'repo-old', 10)],
        memberships: [member('r-old', 'billing-db', 'included')],
      }),
      head: revision({
        series: [series('billing-db', 'repo-new', 'billing-v2', 2)],
        rules: [rule('r-new', 'repo-new', 11)],
        memberships: [member('r-new', 'billing-db', 'included')],
      }),
    });

    expect(coveredMove.removedSeries).toEqual([]);
    expect(coveredMove.finalRuleLosses).toEqual([]);
    expect(coveredMove.assessments[0]).toMatchObject({
      seriesId: 'billing-db',
      change: 'rule-reduced',
      moved: true,
      repositoryChanged: true,
      archiveNameChanged: true,
      baseRepository: 'repo-old',
      headRepository: 'repo-new',
      baseArchiveName: 'billing',
      headArchiveName: 'billing-v2',
    });

    const uncoveredMove = review({
      base: revision({
        series: [series('billing-db', 'repo-old', 'billing', 1)],
        rules: [rule('r-old', 'repo-old', 10)],
        memberships: [member('r-old', 'billing-db', 'included')],
      }),
      head: revision({
        series: [series('billing-db', 'repo-new', 'billing-v2', 2)],
        rules: [rule('r-old', 'repo-old', 10)],
        memberships: [],
      }),
    });

    expect(uncoveredMove.removedSeries).toEqual([]);
    expect(uncoveredMove.finalRuleLosses.map((item) => item.seriesId)).toEqual(['billing-db']);
    expect(uncoveredMove.assessments[0]).toMatchObject({
      change: 'final-rule-lost',
      moved: true,
      headCoveringRuleIds: [],
    });
  });

  it('reports missing selection metadata and unknown selections separately from inventory gaps', () => {
    const report = review({
      base: revision({
        series: [series('app-a', 'repo-a', 'a', 1), series('app-b', 'repo-a', 'b', 2)],
        rules: [rule('r-a', 'repo-a', 10)],
        memberships: [member('r-a', 'app-a', 'included'), member('r-a', 'app-b', 'included')],
      }),
      head: revision({
        inventoryComplete: false,
        series: [series('app-a', 'repo-a', 'a', 1)],
        rules: [rule('r-a', 'repo-a', 10)],
        memberships: [],
      }),
    });

    expect(report.finalRuleLosses).toEqual([]);
    expect(report.removedSeries).toEqual([]);
    expect(report.uncertainSeries.map((item) => item.seriesId)).toEqual(['app-a', 'app-b']);
    expect(report.assessments.find((item) => item.seriesId === 'app-b')).toMatchObject({
      baseStatus: 'covered',
      headStatus: 'unknown',
      change: 'unknown',
    });

    expect(report.unknownSelections).toContainEqual({
      revision: 'head',
      ruleId: 'r-a',
      seriesId: 'app-a',
      reason: 'missing-selection-metadata',
    });
    expect(report.inventoryGaps).toContainEqual({
      revision: 'head',
      reason: 'incomplete-head-inventory',
      seriesId: 'app-b',
    });
  });

  it('distinguishes missing series in incomplete and complete inventories on either side', () => {
    const present = revision({
      series: [series('app', 'repo-a', 'a', 1)],
      rules: [rule('r-a', 'repo-a', 10)],
      memberships: [member('r-a', 'app', 'included')],
    });
    for (const inventoryComplete of [false, true]) {
      const missing = revision({ inventoryComplete });
      const status = inventoryComplete ? 'absent' : 'unknown';
      expect(review({ base: missing, head: present }).assessments[0]).toMatchObject({
        baseStatus: status,
        headStatus: 'covered',
        change: inventoryComplete ? 'series-added' : 'unknown',
      });
      expect(review({ base: present, head: missing }).assessments[0]).toMatchObject({
        baseStatus: 'covered',
        headStatus: status,
        change: inventoryComplete ? 'series-removed' : 'unknown',
      });
    }
  });

  it('produces identical results under input reordering', () => {
    const first = review({
      base: revision({
        series: [series('s-b', 'repo-b', 'daily', 2), series('s-a', 'repo-a', 'daily', 1)],
        rules: [rule('r-b', 'repo-b', 11), rule('r-a', 'repo-a', 10)],
        memberships: [member('r-b', 's-b', 'included', 22), member('r-a', 's-a', 'included', 21)],
      }),
      head: revision({
        series: [series('s-a', 'repo-a', 'daily', 1), series('s-b', 'repo-b', 'daily', 2)],
        rules: [rule('r-a', 'repo-a', 10), rule('r-b', 'repo-b', 11)],
        memberships: [member('r-a', 's-a', 'excluded', 21), member('r-b', 's-b', 'included', 22)],
      }),
    });

    const reordered = review({
      base: revision({
        series: [series('s-a', 'repo-a', 'daily', 1), series('s-b', 'repo-b', 'daily', 2)],
        rules: [rule('r-a', 'repo-a', 10), rule('r-b', 'repo-b', 11)],
        memberships: [member('r-a', 's-a', 'included', 21), member('r-b', 's-b', 'included', 22)],
      }),
      head: revision({
        series: [series('s-b', 'repo-b', 'daily', 2), series('s-a', 'repo-a', 'daily', 1)],
        rules: [rule('r-b', 'repo-b', 11), rule('r-a', 'repo-a', 10)],
        memberships: [member('r-b', 's-b', 'included', 22), member('r-a', 's-a', 'excluded', 21)],
      }),
    });

    expect(reordered).toEqual(first);
  });

  it('keeps conflicting membership records uncertain instead of granting coverage', () => {
    const report = review({
      base: revision({
        series: [series('app-a', 'repo-a', 'a', 1)],
        rules: [rule('r-a', 'repo-a', 10)],
        memberships: [member('r-a', 'app-a', 'included', 20)],
      }),
      head: revision({
        series: [series('app-a', 'repo-a', 'a', 1)],
        rules: [rule('r-a', 'repo-a', 10)],
        memberships: [
          member('r-a', 'app-a', 'included', 20),
          member('r-a', 'app-a', 'excluded', 21),
        ],
      }),
    });

    expect(report.finalRuleLosses).toEqual([]);
    expect(report.assessments[0]).toMatchObject({
      headStatus: 'unknown',
      change: 'unknown',
      uncertaintyReasons: ['conflicting-selection'],
    });
  });

  it('rejects duplicate identifiers, invalid metadata, and out-of-bounds inputs', () => {
    expect(() =>
      review({
        base: revision({
          series: [series('dup', 'repo-a', 'a', 1), series('dup', 'repo-a', 'b', 2)],
        }),
        head: revision(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      review({
        base: revision({
          series: [series('bad id', 'repo-a', 'a', 1)],
        }),
        head: revision(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      review({
        base: revision({
          series: Array.from({ length: 1001 }, (_, i) => series(`s-${i}`, 'repo-a', 'a', 1)),
        }),
        head: revision(),
      }),
    ).toThrow('invalid normalized input');
  });
});
