import { describe, expect, it } from 'vitest';
import { reviewDbtSnapshotColumnRenames } from '../src/dbt-snapshot-column-renames.js';

const snapshot = (
  unique_id: string,
  mappings: { role: string; name: string }[],
  columns: string[],
  overrides: Partial<{ mappingComplete: boolean; outputComplete: boolean }> = {},
) => ({ unique_id, mappingComplete: true, outputComplete: true, mappings, columns, ...overrides });
const consumer = (
  snapshot_id: string,
  unique_id: string,
  references: { role: string; column: string }[],
  referenceComplete = true,
) => ({ snapshot_id, unique_id, referenceComplete, references });
const input = (
  before: ReturnType<typeof snapshot>[],
  after: ReturnType<typeof snapshot>[],
  beforeConsumers: ReturnType<typeof consumer>[],
  afterConsumers: ReturnType<typeof consumer>[],
) => ({ before, after, beforeConsumers, afterConsumers });

describe('reviewDbtSnapshotColumnRenames', () => {
  it('identifies surviving consumers after valid-from and valid-to names swap', () => {
    const old = snapshot(
      'snapshot.pkg.history',
      [
        { role: 'valid_from', name: 'start_at' },
        { role: 'valid_to', name: 'end_at' },
      ],
      ['start_at', 'end_at', 'id'],
    );
    const next = snapshot(
      'snapshot.pkg.history',
      [
        { role: 'valid_from', name: 'end_at' },
        { role: 'valid_to', name: 'start_at' },
      ],
      ['start_at', 'end_at', 'id'],
    );
    const consumers = [
      consumer(old.unique_id, 'model.pkg.report', [
        { role: 'valid_from', column: 'start_at' },
        { role: 'valid_to', column: 'end_at' },
      ]),
    ];
    const result = reviewDbtSnapshotColumnRenames(
      input([old], [next], consumers, [
        consumer(old.unique_id, 'model.pkg.report', [
          { role: 'valid_from', column: 'start_at' },
          { role: 'valid_to', column: 'end_at' },
        ]),
      ]),
    );
    expect(result.findings.map(({ role, priorName, reason }) => [role, priorName, reason])).toEqual(
      [
        ['valid_from', 'start_at', 'name-reused-for-different-role'],
        ['valid_to', 'end_at', 'name-reused-for-different-role'],
      ],
    );
  });

  it('does not flag a coordinated consumer update or an old name retained as an alias', () => {
    const old = snapshot(
      'snapshot.pkg.history',
      [{ role: 'valid_from', name: 'start_at' }],
      ['start_at'],
    );
    const next = snapshot(
      'snapshot.pkg.history',
      [{ role: 'valid_from', name: 'effective_at' }],
      ['effective_at', 'start_at'],
    );
    const result = reviewDbtSnapshotColumnRenames(
      input(
        [old],
        [next],
        [consumer(old.unique_id, 'model.pkg.report', [{ role: 'valid_from', column: 'start_at' }])],
        [
          consumer(old.unique_id, 'model.pkg.report', [
            { role: 'valid_from', column: 'effective_at' },
          ]),
        ],
      ),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes a removed old column from one reused for a different role', () => {
    const old = snapshot(
      'snapshot.pkg.history',
      [
        { role: 'valid_from', name: 'start_at' },
        { role: 'valid_to', name: 'end_at' },
      ],
      ['start_at', 'end_at'],
    );
    const next = snapshot(
      'snapshot.pkg.history',
      [
        { role: 'valid_from', name: 'effective_at' },
        { role: 'valid_to', name: 'finish_at' },
      ],
      ['effective_at', 'finish_at'],
    );
    const result = reviewDbtSnapshotColumnRenames(
      input(
        [old],
        [next],
        [
          consumer(old.unique_id, 'model.pkg.report', [
            { role: 'valid_from', column: 'start_at' },
            { role: 'valid_to', column: 'end_at' },
          ]),
        ],
        [
          consumer(old.unique_id, 'model.pkg.report', [
            { role: 'valid_from', column: 'start_at' },
            { role: 'valid_to', column: 'end_at' },
          ]),
        ],
      ),
    );
    expect(result.findings.map(({ reason }) => reason)).toEqual([
      'column-removed',
      'column-removed',
    ]);
  });

  it('suppresses conclusions for incomplete output and unresolved references', () => {
    const old = snapshot(
      'snapshot.pkg.history',
      [{ role: 'valid_from', name: 'start_at' }],
      ['start_at'],
    );
    const next = snapshot(
      'snapshot.pkg.history',
      [{ role: 'valid_from', name: 'effective_at' }],
      ['effective_at'],
      { outputComplete: false },
    );
    const consumers = [
      consumer(old.unique_id, 'model.pkg.report', [{ role: 'valid_from', column: 'start_at' }]),
    ];
    const result = reviewDbtSnapshotColumnRenames(
      input([old], [next], consumers, [
        consumer(
          old.unique_id,
          'model.pkg.report',
          [{ role: 'valid_from', column: 'start_at' }],
          false,
        ),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map(({ code }) => code)).toEqual([
      'incomplete-output-inventory',
      'unresolved-consumer-references',
    ]);
  });

  it('reports duplicate mappings as ambiguous and keeps same-named snapshots package-scoped', () => {
    const a = snapshot(
      'snapshot.alpha.daily',
      [{ role: 'valid_from', name: 'start_at' }],
      ['start_at'],
    );
    const b = snapshot(
      'snapshot.beta.daily',
      [{ role: 'valid_from', name: 'start_at' }],
      ['start_at'],
    );
    const duplicate = snapshot(
      'snapshot.gamma.daily',
      [
        { role: 'valid_from', name: 'start_at' },
        { role: 'valid_from', name: 'effective_at' },
      ],
      ['start_at', 'effective_at'],
    );
    const after = [
      snapshot(a.unique_id, [{ role: 'valid_from', name: 'effective_at' }], ['effective_at']),
      snapshot(b.unique_id, [{ role: 'valid_from', name: 'effective_at' }], ['effective_at']),
      snapshot(duplicate.unique_id, [{ role: 'valid_from', name: 'new_at' }], ['new_at']),
    ];
    const refs = [a, b, duplicate].map((s) =>
      consumer(s.unique_id, 'model.shared.consumer', [{ role: 'valid_from', column: 'start_at' }]),
    );
    const result = reviewDbtSnapshotColumnRenames(input([a, b, duplicate], after, refs, refs));
    expect(result.findings.map(({ snapshotId }) => snapshotId)).toEqual([a.unique_id, b.unique_id]);
    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-metadata-role',
        snapshotId: duplicate.unique_id,
        role: 'valid_from',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });
});
