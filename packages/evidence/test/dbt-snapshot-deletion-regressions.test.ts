import { describe, expect, it } from 'vitest';
import {
  reviewDbtSnapshotDeletionRegressions,
  type DbtSnapshotDeletionRegressionInput,
} from '../src/dbt-snapshot-deletion-regressions.js';

const requirement = (unique_id: string) => ({ unique_id });
const observation = (
  unique_id: string,
  path: string,
  currentRowsCovered: boolean,
  historicalRowsCovered: boolean | null,
  sourceFile: string,
  line = 1,
) => ({
  unique_id,
  path,
  currentRowsCovered,
  historicalRowsCovered,
  source: { file: sourceFile, line },
});
const compare = (
  requirements: DbtSnapshotDeletionRegressionInput['requirements'],
  baseObservations: DbtSnapshotDeletionRegressionInput['base']['observations'],
  headObservations: DbtSnapshotDeletionRegressionInput['head']['observations'],
  baseComplete = true,
  headComplete = true,
) =>
  reviewDbtSnapshotDeletionRegressions({
    requirements,
    base: { evidenceComplete: baseComplete, observations: baseObservations },
    head: { evidenceComplete: headComplete, observations: headObservations },
  });

describe('reviewDbtSnapshotDeletionRegressions', () => {
  it('reports covered to current-only and attributes both revision sources', () => {
    const report = compare(
      [requirement('snapshot.pkg.daily')],
      [observation('snapshot.pkg.daily', 'policies/delete.yml', true, true, 'base.yml', 4)],
      [observation('snapshot.pkg.daily', 'policies/delete.yml', true, false, 'head.yml', 8)],
    );

    expect(report.regressions).toEqual([
      {
        unique_id: 'snapshot.pkg.daily',
        kind: 'current-only',
        classification: 'regression',
        baseStatus: 'covered',
        headStatus: 'current-only',
        basePaths: ['policies/delete.yml'],
        headPaths: ['policies/delete.yml'],
        baseSources: [{ file: 'base.yml', line: 4 }],
        headSources: [{ file: 'head.yml', line: 8 }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports path loss and lack of current coverage only from a covered base', () => {
    const ids = ['snapshot.pkg.missing', 'snapshot.pkg.no-current'];
    const report = compare(
      ids.map(requirement),
      ids.map((id, index) =>
        observation(id, `policy-${index}.yml`, true, true, 'base.yml', index + 1),
      ),
      [observation(ids[1]!, 'policy-no-current.yml', false, true, 'head.yml')],
    );

    expect(
      report.regressions.map(({ unique_id, kind, headStatus }) => [unique_id, kind, headStatus]),
    ).toEqual([
      ['snapshot.pkg.missing', 'missing-path', 'missing-path'],
      ['snapshot.pkg.no-current', 'no-current-coverage', 'no-current-coverage'],
    ]);
  });

  it('does not report replacement paths that preserve covered status across multiple IDs', () => {
    const report = compare(
      [requirement('snapshot.pkg.daily'), requirement('snapshot.pkg.hourly')],
      [
        observation('snapshot.pkg.daily', 'old/daily.yml', true, true, 'base.yml'),
        observation('snapshot.pkg.hourly', 'old/hourly.yml', true, true, 'base.yml', 2),
      ],
      [
        observation('snapshot.pkg.daily', 'new/daily.yml', true, true, 'head.yml'),
        observation('snapshot.pkg.hourly', 'new/hourly.yml', true, true, 'head.yml', 2),
      ],
    );
    expect(report.regressions).toEqual([]);
    expect(
      report.transitions.map(({ classification, basePaths, headPaths }) => ({
        classification,
        basePaths,
        headPaths,
      })),
    ).toEqual([
      { classification: 'preserved', basePaths: ['old/daily.yml'], headPaths: ['new/daily.yml'] },
      { classification: 'preserved', basePaths: ['old/hourly.yml'], headPaths: ['new/hourly.yml'] },
    ]);
  });

  it('keeps conflicting observations and incomplete inventories as indeterminate', () => {
    const id = 'snapshot.pkg.daily';
    const report = compare(
      [requirement(id)],
      [observation(id, 'policy.yml', true, true, 'base.yml')],
      [
        observation(id, 'policy-a.yml', true, true, 'head-a.yml'),
        observation(id, 'policy-b.yml', true, false, 'head-b.yml'),
      ],
    );
    expect(report.regressions).toEqual([]);
    expect(report.transitions[0]).toMatchObject({
      headStatus: 'conflicting-records',
      classification: 'conflicting-observations',
      evidenceLevel: 'model_inferred',
    });

    const incomplete = compare([requirement(id)], [], [], false, false);
    expect(incomplete.regressions).toEqual([]);
    expect(incomplete.transitions[0]).toMatchObject({
      baseStatus: 'unknown-evidence',
      headStatus: 'unknown-evidence',
      classification: 'missing-information',
    });
  });

  it('keeps equal path names scoped by ID and does not report a pre-existing gap', () => {
    const report = compare(
      [
        requirement('snapshot.alpha.daily'),
        requirement('snapshot.beta.daily'),
        requirement('snapshot.gamma.daily'),
      ],
      [
        observation('snapshot.alpha.daily', 'same.yml', true, true, 'base.yml'),
        observation('snapshot.beta.daily', 'same.yml', true, true, 'base.yml', 2),
        observation('snapshot.gamma.daily', 'gap.yml', true, false, 'base.yml', 3),
      ],
      [
        observation('snapshot.alpha.daily', 'same.yml', true, false, 'head.yml'),
        observation('snapshot.beta.daily', 'same.yml', true, true, 'head.yml', 2),
        observation('snapshot.gamma.daily', 'gap.yml', true, false, 'head.yml', 3),
      ],
    );
    expect(report.regressions.map(({ unique_id, kind }) => [unique_id, kind])).toEqual([
      ['snapshot.alpha.daily', 'current-only'],
    ]);
    expect(
      report.transitions.map(({ unique_id, classification }) => [unique_id, classification]),
    ).toEqual([
      ['snapshot.alpha.daily', 'regression'],
      ['snapshot.beta.daily', 'preserved'],
      ['snapshot.gamma.daily', 'pre-existing-gap'],
    ]);
  });

  it('sorts observation and requirement order deterministically', () => {
    const requirements = [requirement('snapshot.z.last'), requirement('snapshot.a.first')];
    const base = [
      observation('snapshot.z.last', 'z.yml', true, true, 'z.yml'),
      observation('snapshot.a.first', 'a.yml', true, true, 'a.yml'),
    ];
    const head = [
      observation('snapshot.z.last', 'z.yml', true, false, 'z-head.yml'),
      observation('snapshot.a.first', 'a.yml', true, false, 'a-head.yml'),
    ];
    expect(compare(requirements, base, head)).toEqual(
      compare([...requirements].reverse(), [...base].reverse(), [...head].reverse()),
    );
  });
});
