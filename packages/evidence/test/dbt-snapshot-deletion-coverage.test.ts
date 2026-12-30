import { describe, expect, it } from 'vitest';
import { reviewDbtSnapshotDeletionCoverage } from '../src/dbt-snapshot-deletion-coverage.js';

const requirement = (unique_id: string) => ({ unique_id });
const observation = (
  unique_id: string,
  path: string,
  currentRowsCovered: boolean,
  historicalRowsCovered: boolean | null,
  line: number,
  file = 'models/snapshots.yml',
) => ({ unique_id, path, currentRowsCovered, historicalRowsCovered, source: { file, line } });
const assess = (
  requirements: ReturnType<typeof requirement>[],
  observations: ReturnType<typeof observation>[],
  evidenceComplete = true,
) => reviewDbtSnapshotDeletionCoverage({ evidenceComplete, requirements, observations });

describe('reviewDbtSnapshotDeletionCoverage', () => {
  it('matches exact unique IDs and distinguishes historical coverage states', () => {
    const result = assess(
      [
        requirement('snapshot.pkg.all'),
        requirement('snapshot.pkg.current'),
        requirement('snapshot.pkg.unknown'),
      ],
      [
        observation('snapshot.pkg.all', 'policies/all.yml', true, true, 8),
        observation('snapshot.pkg.current', 'policies/current.yml', true, false, 12),
        observation('snapshot.pkg.unknown', 'policies/unknown.yml', true, null, 20),
      ],
    );
    expect(result.assessments.map(({ unique_id, status }) => [unique_id, status])).toEqual([
      ['snapshot.pkg.all', 'covered'],
      ['snapshot.pkg.current', 'current-only'],
      ['snapshot.pkg.unknown', 'unknown-history'],
    ]);
  });

  it('separates an absent path from incomplete evidence and a known path without current coverage', () => {
    const reqs = [requirement('snapshot.pkg.absent'), requirement('snapshot.pkg.no-current')];
    expect(
      assess(reqs, [
        observation('snapshot.pkg.no-current', 'policy.yml', false, true, 3),
      ]).assessments.map((a) => a.status),
    ).toEqual(['missing-path', 'no-current-coverage']);
    expect(assess(reqs, [], false).assessments.map((a) => a.status)).toEqual([
      'unknown-evidence',
      'unknown-evidence',
    ]);
  });

  it('preserves locations and marks duplicate conflicting records unknown deterministically', () => {
    const records = [
      observation('snapshot.pkg.one', 'policy-a.yml', true, true, 22, 'z.yml'),
      observation('snapshot.pkg.one', 'policy-b.yml', true, false, 4, 'a.yml'),
    ];
    const expected = {
      unique_id: 'snapshot.pkg.one',
      status: 'conflicting-records',
      paths: ['policy-a.yml', 'policy-b.yml'],
      sources: [
        { file: 'a.yml', line: 4 },
        { file: 'z.yml', line: 22 },
      ],
      evidenceLevel: 'model_inferred',
    };
    expect(assess([requirement('snapshot.pkg.one')], records).assessments[0]).toEqual(expected);
    expect(
      assess([requirement('snapshot.pkg.one')], [...records].reverse()).assessments[0],
    ).toEqual(expected);
  });

  it('does not merge identically named snapshots in separate packages', () => {
    const result = assess(
      [requirement('snapshot.alpha.daily'), requirement('snapshot.beta.daily')],
      [
        observation('snapshot.alpha.daily', 'alpha.yml', true, true, 1),
        observation('snapshot.beta.daily', 'beta.yml', true, false, 2),
      ],
    );
    expect(
      result.assessments.map(({ unique_id, status, paths }) => [unique_id, status, paths]),
    ).toEqual([
      ['snapshot.alpha.daily', 'covered', ['alpha.yml']],
      ['snapshot.beta.daily', 'current-only', ['beta.yml']],
    ]);
  });

  it('accepts identical duplicates and rejects malformed or unbounded inputs', () => {
    const identical = observation('snapshot.pkg.one', 'policy.yml', true, true, 7);
    expect(
      assess(
        [requirement('snapshot.pkg.one')],
        [identical, { ...identical, source: { file: 'policy.yml', line: 9 } }],
      ).assessments[0]?.status,
    ).toBe('covered');
    expect(() =>
      assess([requirement('snapshot.pkg.one'), requirement('snapshot.pkg.one')], []),
    ).toThrow('invalid normalized input');
    expect(() => assess([requirement('bad id')], [])).toThrow('invalid normalized input');
    expect(() =>
      assess(
        [],
        Array.from({ length: 1001 }, (_, index) =>
          observation(`snapshot.pkg.${index}`, 'policy.yml', true, true, index + 1),
        ),
      ),
    ).toThrow('invalid normalized input');
  });
});
