import { describe, expect, it } from 'vitest';
import {
  comparePgBackRestRetentionFailureDomains,
  reviewPgBackRestRetentionFailureDomains,
  type PgBackRestRetentionFailureDomainInput,
  type RepositoryFailureDomainBinding,
  type StanzaFailureDomainObjective,
} from '../src/pgbackrest-retention-failure-domains.js';
import type { PgBackRestRetentionDeclaration } from '../src/backup-retention-review.js';

const objective = (
  stanza: string,
  kind: 'full-count' | 'time',
  quantity: number,
  minDistinctDomains: number,
  unit?: 'hour' | 'day' | 'week',
): StanzaFailureDomainObjective => ({
  stanza,
  kind,
  quantity,
  minDistinctDomains,
  ...(unit ? { unit } : {}),
});

const binding = (
  stanza: string,
  repository: string,
  domain: string,
  file = 'conf/topology.yaml',
  line = 1,
): RepositoryFailureDomainBinding => ({
  stanza,
  repository,
  domain,
  source: { file, line },
});

const declaration = (
  stanza: string,
  repository: string,
  kind: 'full-count' | 'time',
  quantity: string,
  line: number,
  unit?: 'hour' | 'day' | 'week',
  file = 'conf/pgbackrest.conf',
): PgBackRestRetentionDeclaration => ({
  stanza,
  repository,
  kind,
  quantity,
  source: { file, line },
  ...(unit ? { unit } : {}),
});

const input = (
  objectives: readonly StanzaFailureDomainObjective[],
  bindings: readonly RepositoryFailureDomainBinding[],
  declarations: readonly PgBackRestRetentionDeclaration[],
  inventoryComplete = true,
): PgBackRestRetentionFailureDomainInput => ({
  inventoryComplete,
  objectives,
  bindings,
  declarations,
});

describe('reviewPgBackRestRetentionFailureDomains', () => {
  it('treats co-located qualifying repositories as a single domain and proves shortfall', () => {
    const report = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'full-count', 2, 2)],
        [
          binding('main', 'repo1', 'domain-a', 'conf/topology.yaml', 10),
          binding('main', 'repo2', 'domain-a', 'conf/topology.yaml', 11),
        ],
        [
          declaration('main', 'repo1', 'full-count', '2', 3),
          declaration('main', 'repo2', 'full-count', '3', 8),
        ],
      ),
    );

    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.agentId).toBe('recovery-guard');
    expect(report.assessments).toHaveLength(1);
    expect(report.assessments[0]).toMatchObject({
      stanza: 'main',
      kind: 'full-count',
      status: 'shortfall',
      requiredQuantity: 2,
      minDistinctDomains: 2,
      qualifyingDomains: ['domain-a'],
      qualifyingDomainCount: 1,
      maxPossibleDistinctDomains: 1,
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(report.assessments[0]?.sources).toEqual([
      { file: 'conf/pgbackrest.conf', line: 3 },
      { file: 'conf/pgbackrest.conf', line: 8 },
      { file: 'conf/topology.yaml', line: 10 },
      { file: 'conf/topology.yaml', line: 11 },
    ]);
  });

  it('counts a replacement repository in a different domain as sufficient', () => {
    const report = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'full-count', 2, 2)],
        [
          binding('main', 'repo1', 'domain-a', 'conf/topology.yaml', 10),
          binding('main', 'repo3', 'domain-b', 'conf/topology.yaml', 12),
        ],
        [
          declaration('main', 'repo1', 'full-count', '2', 3),
          declaration('main', 'repo3', 'full-count', '2', 9),
        ],
      ),
    );

    expect(report.assessments[0]).toMatchObject({
      status: 'sufficient',
      qualifyingDomains: ['domain-a', 'domain-b'],
      qualifyingDomainCount: 2,
      maxPossibleDistinctDomains: 2,
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('deduplicates identical repository-to-domain mappings and preserves all source refs', () => {
    const report = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'full-count', 2, 2)],
        [
          binding('main', 'repo1', 'domain-a', 'conf/topology.yaml', 1),
          binding('main', 'repo2', 'domain-b', 'conf/topology.yaml', 2),
          binding('main', 'repo2', 'domain-b', 'conf/topology-copy.yaml', 5),
        ],
        [
          declaration('main', 'repo1', 'full-count', '2', 10),
          declaration('main', 'repo2', 'full-count', '2', 20),
        ],
      ),
    );

    expect(report.assessments[0]).toMatchObject({
      status: 'sufficient',
      qualifyingDomains: ['domain-a', 'domain-b'],
      qualifyingDomainCount: 2,
    });
    const repo2 = report.assessments[0]?.repositories.find((r) => r.repository === 'repo2');
    expect(repo2?.placementStatus).toBe('known');
    expect(repo2?.domain).toBe('domain-b');
    expect(repo2?.sources).toEqual([
      { file: 'conf/pgbackrest.conf', line: 20 },
      { file: 'conf/topology-copy.yaml', line: 5 },
      { file: 'conf/topology.yaml', line: 2 },
    ]);
  });

  it('treats conflicting domain mappings for one repository as unknown placement', () => {
    const report = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'full-count', 2, 2)],
        [
          binding('main', 'repo1', 'domain-a', 'conf/topology.yaml', 1),
          binding('main', 'repo2', 'domain-a', 'conf/topology.yaml', 2),
          binding('main', 'repo2', 'domain-b', 'conf/topology.yaml', 3),
        ],
        [
          declaration('main', 'repo1', 'full-count', '2', 10),
          declaration('main', 'repo2', 'full-count', '2', 20),
        ],
      ),
    );

    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      qualifyingDomains: ['domain-a'],
      qualifyingDomainCount: 1,
      maxPossibleDistinctDomains: 2,
      uncertaintyReasons: ['conflicting-domain-bindings'],
    });
  });

  it('isolates different stanzas so repositories from another stanza never count', () => {
    const report = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('alpha', 'full-count', 2, 2), objective('beta', 'full-count', 2, 1)],
        [binding('alpha', 'repo1', 'domain-a'), binding('beta', 'repo2', 'domain-b')],
        [
          declaration('alpha', 'repo1', 'full-count', '2', 1),
          declaration('beta', 'repo2', 'full-count', '2', 2),
        ],
      ),
    );

    const alpha = report.assessments.find((a) => a.stanza === 'alpha');
    const beta = report.assessments.find((a) => a.stanza === 'beta');
    expect(alpha).toMatchObject({
      status: 'shortfall',
      qualifyingDomains: ['domain-a'],
      qualifyingDomainCount: 1,
    });
    expect(beta).toMatchObject({
      status: 'sufficient',
      qualifyingDomains: ['domain-b'],
      qualifyingDomainCount: 1,
    });
  });

  it('keeps incomplete inventory unknown and distinguishes proven shortfall from resolvable unknowns', () => {
    const incomplete = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'full-count', 2, 2)],
        [binding('main', 'repo1', 'domain-a'), binding('main', 'repo2', 'domain-a')],
        [
          declaration('main', 'repo1', 'full-count', '2', 1),
          declaration('main', 'repo2', 'full-count', '2', 2),
        ],
        false,
      ),
    );
    expect(incomplete.assessments[0]).toMatchObject({
      status: 'unknown',
      qualifyingDomainCount: 0,
      uncertaintyReasons: ['incomplete-inventory'],
    });

    // Missing binding on a sufficient repository could change the result -> unknown.
    const resolvablePlacement = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'full-count', 2, 2)],
        [binding('main', 'repo1', 'domain-a')],
        [
          declaration('main', 'repo1', 'full-count', '2', 1),
          declaration('main', 'repo2', 'full-count', '2', 2),
        ],
      ),
    );
    expect(resolvablePlacement.assessments[0]).toMatchObject({
      status: 'unknown',
      qualifyingDomains: ['domain-a'],
      qualifyingDomainCount: 1,
      maxPossibleDistinctDomains: 2,
      uncertaintyReasons: ['missing-domain-binding'],
    });

    // Missing binding on a shortfall repository cannot help -> proven shortfall.
    const shortfallDespiteUnknownPlacement = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'full-count', 2, 2)],
        [binding('main', 'repo1', 'domain-a')],
        [
          declaration('main', 'repo1', 'full-count', '2', 1),
          declaration('main', 'repo2', 'full-count', '1', 2),
        ],
      ),
    );
    expect(shortfallDespiteUnknownPlacement.assessments[0]).toMatchObject({
      status: 'shortfall',
      qualifyingDomains: ['domain-a'],
      qualifyingDomainCount: 1,
      maxPossibleDistinctDomains: 1,
    });

    // Unknown retention in an already-qualified domain cannot add a new domain -> proven shortfall.
    const shortfallDespiteUnknownRetentionInSameDomain = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'full-count', 2, 2)],
        [binding('main', 'repo1', 'domain-a'), binding('main', 'repo2', 'domain-a')],
        [
          declaration('main', 'repo1', 'full-count', '2', 1),
          declaration('main', 'repo2', 'full-count', 'invalid', 2),
        ],
      ),
    );
    expect(shortfallDespiteUnknownRetentionInSameDomain.assessments[0]).toMatchObject({
      status: 'shortfall',
      qualifyingDomains: ['domain-a'],
      qualifyingDomainCount: 1,
      maxPossibleDistinctDomains: 1,
    });

    // Unknown retention in a distinct domain could qualify -> unknown.
    const unknownRetentionInOtherDomain = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'full-count', 2, 2)],
        [binding('main', 'repo1', 'domain-a'), binding('main', 'repo2', 'domain-b')],
        [
          declaration('main', 'repo1', 'full-count', '2', 1),
          declaration('main', 'repo2', 'full-count', 'invalid', 2),
        ],
      ),
    );
    expect(unknownRetentionInOtherDomain.assessments[0]).toMatchObject({
      status: 'unknown',
      qualifyingDomains: ['domain-a'],
      qualifyingDomainCount: 1,
      maxPossibleDistinctDomains: 2,
      uncertaintyReasons: ['uncertain-quantity'],
    });
  });

  it('evaluates time and full-count requirements separately without converting between them', () => {
    const report = reviewPgBackRestRetentionFailureDomains(
      input(
        [objective('main', 'time', 7, 2, 'day'), objective('main', 'full-count', 2, 2)],
        [binding('main', 'repo1', 'domain-a'), binding('main', 'repo2', 'domain-b')],
        [
          declaration('main', 'repo1', 'time', '1', 1, 'week'),
          declaration('main', 'repo2', 'time', '168', 2, 'hour'),
          declaration('main', 'repo1', 'full-count', '2', 3),
        ],
      ),
    );

    const timeAssessment = report.assessments.find((a) => a.kind === 'time');
    const countAssessment = report.assessments.find((a) => a.kind === 'full-count');
    expect(timeAssessment).toMatchObject({
      status: 'sufficient',
      requiredQuantity: 168,
      unit: 'hour',
      qualifyingDomains: ['domain-a', 'domain-b'],
      qualifyingDomainCount: 2,
    });
    expect(countAssessment).toMatchObject({
      status: 'unknown',
      requiredQuantity: 2,
      qualifyingDomains: ['domain-a'],
      qualifyingDomainCount: 1,
      maxPossibleDistinctDomains: 2,
      uncertaintyReasons: ['missing-declaration'],
    });
  });

  it('rejects invalid normalized input', () => {
    expect(() =>
      reviewPgBackRestRetentionFailureDomains(
        input([objective('main', 'full-count', 2, 0)], [], []),
      ),
    ).toThrow(/^invalid normalized input$/);
    expect(() =>
      reviewPgBackRestRetentionFailureDomains(input([objective('main', 'time', 7, 1)], [], [])),
    ).toThrow(/^invalid normalized input$/);
    expect(() =>
      reviewPgBackRestRetentionFailureDomains(
        input([objective('main', 'full-count', 2, 1, 'day')], [], []),
      ),
    ).toThrow(/^invalid normalized input$/);
    expect(() =>
      reviewPgBackRestRetentionFailureDomains(
        input(
          [objective('main', 'full-count', 2, 1), objective('main', 'full-count', 3, 2)],
          [],
          [],
        ),
      ),
    ).toThrow(/^invalid normalized input$/);
  });
});

describe('comparePgBackRestRetentionFailureDomains', () => {
  it('detects lost independence when every repository still meets its individual objective', () => {
    const objectives = [objective('main', 'full-count', 2, 2)];
    const declarations = [
      declaration('main', 'repo1', 'full-count', '2', 1),
      declaration('main', 'repo2', 'full-count', '2', 2),
    ];

    const report = comparePgBackRestRetentionFailureDomains({
      before: input(
        objectives,
        [
          binding('main', 'repo1', 'domain-a', 'conf/topology.yaml', 1),
          binding('main', 'repo2', 'domain-b', 'conf/topology.yaml', 2),
        ],
        declarations,
      ),
      after: input(
        objectives,
        [
          binding('main', 'repo1', 'domain-a', 'conf/topology.yaml', 1),
          binding('main', 'repo2', 'domain-a', 'conf/topology.yaml', 2),
        ],
        declarations,
      ),
    });

    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.lostIndependence).toHaveLength(1);
    expect(report.persistentShortfalls).toEqual([]);
    expect(report.recoveredIndependence).toEqual([]);
    expect(report.newlyUnknown).toEqual([]);
    expect(report.lostIndependence[0]?.before).toMatchObject({
      status: 'sufficient',
      qualifyingDomains: ['domain-a', 'domain-b'],
      qualifyingDomainCount: 2,
    });
    expect(report.lostIndependence[0]?.after).toMatchObject({
      status: 'shortfall',
      qualifyingDomains: ['domain-a'],
      qualifyingDomainCount: 1,
    });
    expect(
      report.lostIndependence[0]?.after.repositories.every(
        (r) => r.retentionStatus === 'sufficient',
      ),
    ).toBe(true);
  });

  it('reports recovered independence when a co-located repository is replaced in another domain', () => {
    const objectives = [objective('main', 'time', 7, 2, 'day')];
    const report = comparePgBackRestRetentionFailureDomains({
      before: input(
        objectives,
        [binding('main', 'repo1', 'domain-a'), binding('main', 'repo2', 'domain-a')],
        [
          declaration('main', 'repo1', 'time', '7', 1, 'day'),
          declaration('main', 'repo2', 'time', '7', 2, 'day'),
        ],
      ),
      after: input(
        objectives,
        [binding('main', 'repo1', 'domain-a'), binding('main', 'repo3', 'domain-b')],
        [
          declaration('main', 'repo1', 'time', '1', 1, 'week'),
          declaration('main', 'repo3', 'time', '168', 3, 'hour'),
        ],
      ),
    });

    expect(report.recoveredIndependence).toHaveLength(1);
    expect(report.lostIndependence).toEqual([]);
  });

  it('separates persistent shortfall and newly unknown transitions', () => {
    const objectives = [
      objective('persistent', 'full-count', 2, 2),
      objective('unknown', 'full-count', 2, 2),
    ];
    const report = comparePgBackRestRetentionFailureDomains({
      before: input(
        objectives,
        [
          binding('persistent', 'repo1', 'domain-a'),
          binding('persistent', 'repo2', 'domain-a'),
          binding('unknown', 'repo1', 'domain-a'),
          binding('unknown', 'repo2', 'domain-b'),
        ],
        [
          declaration('persistent', 'repo1', 'full-count', '2', 1),
          declaration('persistent', 'repo2', 'full-count', '2', 2),
          declaration('unknown', 'repo1', 'full-count', '2', 3),
          declaration('unknown', 'repo2', 'full-count', '2', 4),
        ],
      ),
      after: input(
        objectives,
        [
          binding('persistent', 'repo1', 'domain-a'),
          binding('persistent', 'repo2', 'domain-a'),
          binding('unknown', 'repo1', 'domain-a'),
        ],
        [
          declaration('persistent', 'repo1', 'full-count', '2', 11),
          declaration('persistent', 'repo2', 'full-count', '2', 12),
          declaration('unknown', 'repo1', 'full-count', '2', 13),
          declaration('unknown', 'repo2', 'full-count', '2', 14),
        ],
      ),
    });

    expect(report.persistentShortfalls.map((c) => c.after.stanza)).toEqual(['persistent']);
    expect(report.newlyUnknown.map((c) => c.after.stanza)).toEqual(['unknown']);
  });

  it('rejects mismatched objectives across revisions', () => {
    expect(() =>
      comparePgBackRestRetentionFailureDomains({
        before: input([objective('main', 'full-count', 2, 2)], [], []),
        after: input([objective('main', 'full-count', 2, 3)], [], []),
      }),
    ).toThrow(/^invalid normalized input$/);
  });
});
