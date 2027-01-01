import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationSequenceBounds,
  type PostgreSqlSequenceSettings,
} from '../src/migration-sequence-bounds.js';

const seq = (schema: string, name: string) => ({ schema, name });
const settings = (
  overrides: Partial<PostgreSqlSequenceSettings> = {},
): PostgreSqlSequenceSettings => ({
  increment: '1',
  minimum: '1',
  maximum: '100',
  start: '1',
  cache: '1',
  cycle: false,
  ...overrides,
});
const source = { path: 'migrations/004.sql', line: 12 };
const base = () => ({
  before: {
    complete: true,
    sequences: [seq('public', 'order_id_seq'), seq('audit', 'order_id_seq')],
  },
  after: {
    complete: true,
    sequences: [seq('public', 'order_id_seq'), seq('audit', 'order_id_seq')],
  },
  beforeSettings: [
    { sequence: seq('public', 'order_id_seq'), settings: settings() },
    { sequence: seq('audit', 'order_id_seq'), settings: settings({ maximum: '200' }) },
  ],
  afterSettings: [
    { sequence: seq('public', 'order_id_seq'), settings: settings({ maximum: '99' }) },
    { sequence: seq('audit', 'order_id_seq'), settings: settings({ maximum: '200' }) },
  ],
  renames: [] as { from: ReturnType<typeof seq>; to: ReturnType<typeof seq> }[],
  sources: [source],
});

describe('migration sequence bounds', () => {
  it('reports reduced ascending upper bounds with schema-qualified identity', () => {
    const result = analyzeMigrationSequenceBounds(base());
    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'sequence-upper-bound-reduced',
          sequence: seq('public', 'order_id_seq'),
          beforeValue: '100',
          afterValue: '99',
          sources: [source],
        },
      ],
    });
  });

  it('handles widened bounds, negative increments, and exact integers beyond safe range', () => {
    const input = base();
    input.before.sequences = [seq('public', 'descending')];
    input.after.sequences = [seq('public', 'descending')];
    input.beforeSettings = [
      {
        sequence: seq('public', 'descending'),
        settings: settings({
          increment: '-2',
          minimum: '-9007199254740993000',
          maximum: '-1',
          start: '-1',
        }),
      },
    ];
    input.afterSettings = [
      {
        sequence: seq('public', 'descending'),
        settings: settings({
          increment: '-2',
          minimum: '-9007199254740992999',
          maximum: '-1',
          start: '-1',
        }),
      },
    ];
    expect(analyzeMigrationSequenceBounds(input).diagnostics[0]).toMatchObject({
      code: 'sequence-lower-bound-raised',
      beforeValue: '-9007199254740993000',
      afterValue: '-9007199254740992999',
    });
    input.beforeSettings[0]!.settings = settings({ increment: '1', minimum: '1', maximum: '1000' });
    input.afterSettings[0]!.settings = settings({ increment: '1', minimum: '1', maximum: '2000' });
    expect(analyzeMigrationSequenceBounds(input).diagnostics).toEqual([]);
  });

  it('reports a cycle change separately and marks changed or zero increments inconclusive', () => {
    const input = base();
    input.beforeSettings[0]!.settings = settings({ cycle: false });
    input.afterSettings[0]!.settings = settings({ cycle: true });
    expect(analyzeMigrationSequenceBounds(input).diagnostics.map((d) => d.code)).toEqual([
      'sequence-cycle-changed',
    ]);
    input.afterSettings[0]!.settings = settings({ increment: '2', cycle: true });
    expect(analyzeMigrationSequenceBounds(input).diagnostics[0]).toMatchObject({
      code: 'sequence-settings-inconclusive',
    });
    input.beforeSettings[0]!.settings = settings({ increment: '0' });
    expect(analyzeMigrationSequenceBounds(input).diagnostics[0]).toMatchObject({
      code: 'sequence-settings-inconclusive',
    });
  });

  it('keeps malformed, oversized, missing and renamed settings inconclusive', () => {
    const input = base();
    input.afterSettings[0]!.settings = settings({ maximum: '01' });
    expect(analyzeMigrationSequenceBounds(input).diagnostics[0]).toMatchObject({
      code: 'sequence-settings-inconclusive',
      sequence: seq('public', 'order_id_seq'),
      sources: [source],
    });
    input.afterSettings[0]!.settings = settings({ maximum: '9'.repeat(21) });
    expect(analyzeMigrationSequenceBounds(input).diagnostics[0]?.code).toBe(
      'sequence-settings-inconclusive',
    );
    input.afterSettings = [];
    expect(analyzeMigrationSequenceBounds(input).diagnostics[0]?.code).toBe(
      'sequence-settings-inconclusive',
    );

    input.before = { complete: true, sequences: [seq('public', 'old_seq')] };
    input.after = { complete: true, sequences: [seq('public', 'new_seq')] };
    input.beforeSettings = [{ sequence: seq('public', 'old_seq'), settings: settings() }];
    input.afterSettings = [
      { sequence: seq('public', 'new_seq'), settings: settings({ maximum: '99' }) },
    ];
    input.renames = [{ from: seq('public', 'old_seq'), to: seq('public', 'new_seq') }];
    expect(analyzeMigrationSequenceBounds(input).diagnostics[0]).toMatchObject({
      code: 'sequence-upper-bound-reduced',
      sequence: seq('public', 'old_seq'),
      renamedTo: seq('public', 'new_seq'),
    });
  });

  it('rejects incomplete inventories and sorts diagnostics and locations deterministically', () => {
    const input = base();
    expect(() =>
      analyzeMigrationSequenceBounds({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toThrow('incomplete inventory');
    input.before.sequences.push(seq('public', 'a_seq'));
    input.after.sequences.push(seq('public', 'a_seq'));
    input.beforeSettings.push({ sequence: seq('public', 'a_seq'), settings: settings() });
    input.afterSettings.push({
      sequence: seq('public', 'a_seq'),
      settings: settings({ maximum: '99' }),
    });
    input.sources.push({ path: 'migrations/003.sql', line: 2 });
    expect(analyzeMigrationSequenceBounds(input).diagnostics.map((d) => d.sequence.name)).toEqual([
      'a_seq',
      'order_id_seq',
    ]);
    expect(analyzeMigrationSequenceBounds(input).diagnostics[0]?.sources).toEqual([
      { path: 'migrations/003.sql', line: 2 },
      source,
    ]);
  });
});
