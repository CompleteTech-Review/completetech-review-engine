import { describe, expect, it } from 'vitest';
import {
  assessVeleroBackupRestoreKindIntersection,
  type VeleroBackupRestoreKindIntersectionInput,
  type VeleroBackupRestorePair,
  type VeleroCanonicalResourceKind,
  type VeleroKindSelection,
  type VeleroRecoveryObjective,
} from '../src/velero-backup-restore-kind-intersection.js';

const namespaced = (
  apiGroup: string,
  kind: string,
  namespace = 'prod',
): VeleroCanonicalResourceKind => ({
  apiGroup,
  kind,
  scope: 'namespaced',
  namespace,
});

const cluster = (apiGroup: string, kind: string): VeleroCanonicalResourceKind => ({
  apiGroup,
  kind,
  scope: 'cluster',
});

const explicit = (
  included: readonly VeleroCanonicalResourceKind[],
  excluded: readonly VeleroCanonicalResourceKind[] = [],
  file = 'config/selection.yaml',
  line = 10,
): VeleroKindSelection => ({
  kind: 'explicit',
  included,
  excluded,
  source: { file, line },
});

const makePair = (
  pairId: string,
  backupSelection: VeleroKindSelection,
  restoreSelection: VeleroKindSelection,
  backupId = `backup-${pairId}`,
  restoreId = `restore-${pairId}`,
): VeleroBackupRestorePair => ({
  pairId,
  backupId,
  restoreId,
  backupSelection,
  restoreSelection,
});

const makeObjective = (patch: Partial<VeleroRecoveryObjective> = {}): VeleroRecoveryObjective => {
  const deployment = namespaced('apps', 'Deployment');
  const configMap = namespaced('', 'ConfigMap');
  const crd = cluster('apiextensions.k8s.io', 'CustomResourceDefinition');
  return {
    objectiveId: 'obj-1',
    clusterId: 'cluster-a',
    requiredKinds: [deployment, configMap, crd],
    inventory: {
      kind: 'complete',
      resources: [deployment, configMap, crd],
      source: { file: 'inventory/cluster-a.json', line: 1 },
    },
    pairs: [
      makePair(
        'pair-1',
        explicit([deployment, configMap, crd], [], 'backup/b1.yaml', 5),
        explicit([deployment, configMap, crd], [], 'restore/r1.yaml', 8),
      ),
    ],
    ...patch,
  };
};

const run = (input: VeleroBackupRestoreKindIntersectionInput) =>
  assessVeleroBackupRestoreKindIntersection(input);

describe('assessVeleroBackupRestoreKindIntersection', () => {
  it('reports survival when both explicit selections cover all required kinds in a complete inventory', () => {
    const report = run({ objectives: [makeObjective()] });
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.limitations.length).toBeGreaterThan(0);
    expect(report.objectives[0]).toMatchObject({
      objectiveId: 'obj-1',
      clusterId: 'cluster-a',
      status: 'covered',
      compatiblePairIds: ['pair-1'],
      evidenceLevel: 'model_inferred',
    });
    expect(report.objectives[0]?.pairAssessments[0]).toMatchObject({
      pairId: 'pair-1',
      status: 'survived',
      omittedKinds: [],
      inconclusiveKinds: [],
      evidenceLevel: 'model_inferred',
    });
    expect(report.objectives[0]?.pairAssessments[0]?.survivingKinds).toHaveLength(3);
  });

  it('attributes omissions for two individually nonempty selections with no overlap', () => {
    const a = namespaced('apps', 'Deployment', 'prod');
    const b = namespaced('', 'ConfigMap', 'prod');
    const c = cluster('rbac.authorization.k8s.io', 'ClusterRole');
    const report = run({
      objectives: [
        makeObjective({
          requiredKinds: [a, b, c],
          inventory: {
            kind: 'complete',
            resources: [a, b, c],
            source: { file: 'inventory/cluster-a.json', line: 1 },
          },
          pairs: [
            makePair(
              'disjoint',
              explicit([a], [], 'backup/b1.yaml', 4),
              explicit([b], [], 'restore/r1.yaml', 7),
            ),
          ],
        }),
      ],
    });
    const pair = report.objectives[0]?.pairAssessments[0];
    expect(report.objectives[0]?.status).toBe('omitted');
    expect(report.objectives[0]?.compatiblePairIds).toEqual([]);
    expect(pair?.status).toBe('omitted');
    expect(pair?.survivingKinds).toEqual([]);
    expect(pair?.omittedKinds.map((entry) => [entry.resource.kind, entry.attribution])).toEqual([
      ['ConfigMap', 'backup'],
      ['Deployment', 'restore'],
      ['ClusterRole', 'both'],
    ]);
  });

  it('detects changed exclusions subtracting from explicit inclusions on backup, restore, or both', () => {
    const a = namespaced('apps', 'Deployment');
    const b = namespaced('', 'Secret');
    const c = namespaced('', 'ConfigMap');
    const report = run({
      objectives: [
        makeObjective({
          requiredKinds: [a, b, c],
          inventory: {
            kind: 'complete',
            resources: [a, b, c],
            source: { file: 'inventory/cluster-a.json', line: 1 },
          },
          pairs: [
            makePair(
              'before',
              explicit([a, b, c], [], 'backup/before.yaml', 3),
              explicit([a, b, c], [], 'restore/before.yaml', 6),
            ),
            makePair(
              'after',
              explicit([a, b, c], [b, c], 'backup/after.yaml', 3),
              explicit([a, b, c], [a, c], 'restore/after.yaml', 6),
            ),
          ],
        }),
      ],
    });
    const before = report.objectives[0]?.pairAssessments.find((p) => p.pairId === 'before');
    const after = report.objectives[0]?.pairAssessments.find((p) => p.pairId === 'after');
    expect(before?.status).toBe('survived');
    expect(after?.status).toBe('omitted');
    expect(after?.survivingKinds).toEqual([]);
    expect(
      after?.omittedKinds.map((entry) => [
        entry.resource.kind,
        entry.backupStatus,
        entry.restoreStatus,
        entry.attribution,
      ]),
    ).toEqual([
      ['ConfigMap', 'excluded', 'excluded', 'both'],
      ['Secret', 'excluded', 'included', 'backup'],
      ['Deployment', 'included', 'excluded', 'restore'],
    ]);
  });

  it('covers an objective when a compatible replacement backup satisfies the required kinds', () => {
    const a = namespaced('apps', 'Deployment');
    const b = namespaced('', 'ConfigMap');
    const report = run({
      objectives: [
        makeObjective({
          requiredKinds: [a, b],
          inventory: {
            kind: 'complete',
            resources: [a, b],
            source: { file: 'inventory/cluster-a.json', line: 1 },
          },
          pairs: [
            makePair(
              'pair-old',
              explicit([a], [b], 'backup/old.yaml', 2),
              explicit([a, b], [], 'restore/main.yaml', 5),
              'backup-old',
              'restore-main',
            ),
            makePair(
              'pair-replacement',
              explicit([a, b], [], 'backup/replacement.yaml', 2),
              explicit([a, b], [], 'restore/main.yaml', 5),
              'backup-replacement',
              'restore-main',
            ),
          ],
        }),
      ],
    });
    expect(report.objectives[0]?.status).toBe('covered');
    expect(report.objectives[0]?.compatiblePairIds).toEqual(['pair-replacement']);
    const oldPair = report.objectives[0]?.pairAssessments.find((p) => p.pairId === 'pair-old');
    expect(oldPair?.status).toBe('omitted');
    expect(oldPair?.omittedKinds[0]).toMatchObject({
      resource: b,
      attribution: 'backup',
    });
  });

  it('keeps identical kind names in separate API groups distinct', () => {
    const groupA = namespaced('group-a.example.io', 'Widget', 'prod');
    const groupB = namespaced('group-b.example.io', 'Widget', 'prod');
    const core = namespaced('', 'Widget', 'prod');
    const report = run({
      objectives: [
        makeObjective({
          requiredKinds: [groupA, groupB, core],
          inventory: {
            kind: 'complete',
            resources: [groupA, groupB, core],
            source: { file: 'inventory/cluster-a.json', line: 1 },
          },
          pairs: [
            makePair(
              'pair-1',
              explicit([groupA, core], [], 'backup/b1.yaml', 2),
              explicit([groupA, groupB], [], 'restore/r1.yaml', 5),
            ),
          ],
        }),
      ],
    });
    const pair = report.objectives[0]?.pairAssessments[0];
    expect(pair?.survivingKinds).toEqual([groupA]);
    expect(pair?.omittedKinds.map((entry) => [entry.resource.apiGroup, entry.attribution])).toEqual(
      [
        ['', 'restore'],
        ['group-b.example.io', 'backup'],
      ],
    );
  });

  it('keeps namespace scope, different namespaces, and cluster scope distinct', () => {
    const prod = namespaced('example.io', 'Policy', 'prod');
    const stage = namespaced('example.io', 'Policy', 'stage');
    const clusterWide = cluster('example.io', 'Policy');
    const report = run({
      objectives: [
        makeObjective({
          requiredKinds: [prod, stage, clusterWide],
          inventory: {
            kind: 'complete',
            resources: [prod, stage, clusterWide],
            source: { file: 'inventory/cluster-a.json', line: 1 },
          },
          pairs: [
            makePair(
              'pair-1',
              explicit([prod, clusterWide], [], 'backup/b1.yaml', 2),
              explicit([prod, stage], [], 'restore/r1.yaml', 5),
            ),
          ],
        }),
      ],
    });
    const pair = report.objectives[0]?.pairAssessments[0];
    expect(pair?.survivingKinds).toEqual([prod]);
    expect(
      pair?.omittedKinds.map((entry) => [
        entry.resource.scope,
        entry.resource.namespace ?? null,
        entry.attribution,
      ]),
    ).toEqual([
      ['cluster', null, 'restore'],
      ['namespaced', 'stage', 'backup'],
    ]);
  });

  it('reports missing, incomplete, and absent inventory entries as inconclusive', () => {
    const a = namespaced('apps', 'Deployment');
    const b = namespaced('', 'ConfigMap');
    const report = run({
      objectives: [
        makeObjective({
          objectiveId: 'obj-missing',
          requiredKinds: [a],
          inventory: { kind: 'missing', source: { file: 'inventory/missing.json', line: 1 } },
          pairs: [makePair('p1', explicit([a]), explicit([a]))],
        }),
        makeObjective({
          objectiveId: 'obj-incomplete',
          requiredKinds: [a],
          inventory: { kind: 'incomplete', source: { file: 'inventory/partial.json', line: 1 } },
          pairs: [makePair('p1', explicit([a]), explicit([a]))],
        }),
        makeObjective({
          objectiveId: 'obj-absent',
          requiredKinds: [a, b],
          inventory: {
            kind: 'complete',
            resources: [a],
            source: { file: 'inventory/complete.json', line: 1 },
          },
          pairs: [makePair('p1', explicit([a, b]), explicit([a, b]))],
        }),
      ],
    });
    expect(report.objectives[0]).toMatchObject({
      objectiveId: 'obj-absent',
      status: 'inconclusive',
    });
    expect(report.objectives[0]?.pairAssessments[0]?.inconclusiveKinds[0]).toMatchObject({
      resource: b,
      inInventory: false,
      inconclusiveReasons: ['absent-from-source-inventory'],
    });
    expect(
      report.objectives[1]?.pairAssessments[0]?.inconclusiveKinds[0]?.inconclusiveReasons,
    ).toEqual(['incomplete-source-inventory']);
    expect(
      report.objectives[2]?.pairAssessments[0]?.inconclusiveKinds[0]?.inconclusiveReasons,
    ).toEqual(['missing-source-inventory']);
  });

  it('keeps uncertain selectors inconclusive instead of guessing plugin behavior or attribution', () => {
    const a = namespaced('apps', 'Deployment');
    const report = run({
      objectives: [
        makeObjective({
          requiredKinds: [a],
          inventory: {
            kind: 'complete',
            resources: [a],
            source: { file: 'inventory/cluster-a.json', line: 1 },
          },
          pairs: [
            makePair(
              'p-backup-uncertain',
              {
                kind: 'uncertain',
                reason: 'plugin-dependent',
                source: { file: 'b.yaml', line: 1 },
              },
              explicit([], [a], 'r.yaml', 2),
            ),
            makePair('p-restore-uncertain', explicit([a], [], 'b.yaml', 1), {
              kind: 'uncertain',
              reason: 'wildcard',
              source: { file: 'r.yaml', line: 2 },
            }),
            makePair(
              'p-both-uncertain',
              { kind: 'uncertain', reason: 'label-selector', source: { file: 'b.yaml', line: 1 } },
              {
                kind: 'uncertain',
                reason: 'incomplete-extraction',
                source: { file: 'r.yaml', line: 2 },
              },
            ),
          ],
        }),
      ],
    });
    expect(report.objectives[0]?.status).toBe('inconclusive');
    expect(
      report.objectives[0]?.pairAssessments.map((p) => [
        p.pairId,
        p.inconclusiveKinds[0]?.backupStatus,
        p.inconclusiveKinds[0]?.restoreStatus,
        p.inconclusiveKinds[0]?.inconclusiveReasons,
      ]),
    ).toEqual([
      ['p-backup-uncertain', 'unknown', 'excluded', ['uncertain-backup-selector']],
      [
        'p-both-uncertain',
        'unknown',
        'unknown',
        ['uncertain-backup-selector', 'uncertain-restore-selector'],
      ],
      ['p-restore-uncertain', 'included', 'unknown', ['uncertain-restore-selector']],
    ]);
  });

  it('sorts output deterministically, treats empty pairs as inconclusive, and does not mutate input', () => {
    const input: VeleroBackupRestoreKindIntersectionInput = {
      objectives: [
        makeObjective({ objectiveId: 'obj-b', pairs: [] }),
        makeObjective({ objectiveId: 'obj-a' }),
      ],
    };
    const before = structuredClone(input);
    const report = run(input);
    expect(input).toEqual(before);
    expect(report.objectives.map((o) => [o.objectiveId, o.status])).toEqual([
      ['obj-a', 'covered'],
      ['obj-b', 'inconclusive'],
    ]);
  });

  it('rejects malformed, duplicate, scope-mismatched, and oversized inputs generically', () => {
    const valid = namespaced('apps', 'Deployment');
    const badInputs: unknown[] = [
      {},
      { objectives: new Array(1) },
      { objectives: [makeObjective(), makeObjective()] },
      {
        objectives: [
          makeObjective({
            requiredKinds: [valid, valid],
          }),
        ],
      },
      {
        objectives: [
          makeObjective({
            requiredKinds: [{ apiGroup: 'apps', kind: 'Deployment', scope: 'namespaced' }],
          }),
        ],
      },
      {
        objectives: [
          makeObjective({
            requiredKinds: [
              { apiGroup: 'apps', kind: 'Deployment', scope: 'cluster', namespace: 'prod' },
            ],
          }),
        ],
      },
      {
        objectives: [
          makeObjective({
            requiredKinds: [{ apiGroup: 'INVALID GROUP', kind: 'Deployment', scope: 'cluster' }],
          }),
        ],
      },
      {
        objectives: [
          makeObjective({
            pairs: [
              makePair('dup', explicit([valid]), explicit([valid])),
              makePair('dup', explicit([valid]), explicit([valid])),
            ],
          }),
        ],
      },
      {
        objectives: [
          makeObjective({
            inventory: { kind: 'missing', source: { file: '../escape.json', line: 1 } },
          }),
        ],
      },
      {
        objectives: [
          makeObjective({
            requiredKinds: Array.from({ length: 1001 }, (_, i) =>
              namespaced('apps', `Kind${i}`, 'prod'),
            ),
          }),
        ],
      },
    ];
    for (const bad of badInputs) {
      expect(() => run(bad as VeleroBackupRestoreKindIntersectionInput)).toThrow(
        /^invalid normalized input$/,
      );
    }
  });
});
