import { describe, expect, it } from 'vitest';
import { compareBackupRestoreChainContinuity } from '../src/backup-restore-chain-continuity.js';

const backup = (
  label: string,
  kind: 'full' | 'differential' | 'incremental',
  prerequisites: string[] = [],
  extra: Record<string, unknown> = {},
) => {
  const values = { repository: 'repo1', stanza: 'main', ...extra };
  return {
    ...values,
    label,
    kind,
    prerequisites: prerequisites.map((parent) => ({ ...values, label: parent })),
  };
};
const inventory = (backups: unknown[], complete = true) => ({ backups, complete });
const compare = (base: unknown, proposed: unknown) =>
  compareBackupRestoreChainContinuity({ base: base as never, proposed: proposed as never });

describe('pgBackRest backup restore chain continuity', () => {
  it('reports loss of a middle incremental while its full backup remains', () => {
    const base = inventory([
      backup('F001', 'full'),
      backup('I002', 'incremental', ['F001']),
      backup('I003', 'incremental', ['I002'], { retained: true }),
    ]);
    const result = compare(
      base,
      inventory([
        backup('F001', 'full'),
        backup('I003', 'incremental', ['I002'], { retained: true }),
      ]),
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'missing-prerequisite',
        retained: 'repo1/main/I003',
        missing: 'repo1/main/I002',
      }),
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('shares and validates common differential parents for retained points', () => {
    const records = [
      backup('F001', 'full'),
      backup('D002', 'differential', ['F001']),
      backup('I003', 'incremental', ['D002'], { retained: true }),
      backup('I004', 'incremental', ['D002'], { retained: true }),
    ];
    expect(compare(inventory(records), inventory(records)).findings).toEqual([]);
  });

  it('reports a removed shared parent for each retained recovery point', () => {
    const base = inventory([
      backup('F001', 'full'),
      backup('D002', 'differential', ['F001']),
      backup('I003', 'incremental', ['D002'], { retained: true }),
      backup('I004', 'incremental', ['D002'], { retained: true }),
    ]);
    const result = compare(base, inventory(base.backups.slice(1)));
    expect(result.findings).toHaveLength(2);
    expect(result.findings.map(({ retained }) => retained)).toEqual([
      'repo1/main/I003',
      'repo1/main/I004',
    ]);
    expect(result.findings.map(({ missing }) => missing)).toEqual([
      'repo1/main/F001',
      'repo1/main/F001',
    ]);
  });

  it('scopes identities to repository and stanza even when labels repeat', () => {
    const records = [
      backup('F001', 'full'),
      backup('I002', 'incremental', ['F001'], { retained: true }),
      backup('F001', 'full', [], { repository: 'repo2' }),
      backup('I002', 'incremental', ['F001'], { repository: 'repo2', retained: true }),
    ];
    expect(compare(inventory(records), inventory(records)).diagnostics).toEqual([]);
  });

  it('ignores removed backups unrelated to retained recovery points', () => {
    const full = backup('F001', 'full');
    const retained = backup('D002', 'differential', ['F001'], { retained: true });
    const unrelated = backup('F099', 'full');
    expect(
      compare(inventory([full, retained, unrelated]), inventory([full, retained])).findings,
    ).toEqual([]);
  });

  it('is deterministic when inventory order changes', () => {
    const records = [
      backup('F001', 'full'),
      backup('I002', 'incremental', ['F001']),
      backup('I003', 'incremental', ['I002'], { retained: true }),
    ];
    const left = compare(inventory(records), inventory([records[2], records[0]]));
    const right = compare(inventory([...records].reverse()), inventory([records[0], records[2]]));
    expect(left).toEqual(right);
  });

  it('distinguishes missing ancestors, incomplete evidence, cycles and conflicts', () => {
    const missing = compare(
      inventory([
        backup('F001', 'full'),
        backup('I003', 'incremental', ['I002'], { retained: true }),
      ]),
      inventory([
        backup('F001', 'full'),
        backup('I003', 'incremental', ['I002'], { retained: true }),
      ]),
    );
    expect(missing.diagnostics.map(({ code }) => code)).toContain('missing-ancestor');

    const incomplete = compare(
      inventory([backup('I003', 'incremental', ['I002'], { retained: true })], false),
      inventory([backup('I003', 'incremental', ['I002'], { retained: true })], false),
    );
    expect(incomplete.diagnostics.map(({ code }) => code)).toContain('incomplete-inventory');

    const cycle = inventory([
      backup('I002', 'incremental', ['I003']),
      backup('I003', 'incremental', ['I002'], { retained: true }),
    ]);
    expect(compare(cycle, cycle).diagnostics.map(({ code }) => code)).toContain('cycle');

    const conflict = inventory([
      backup('F001', 'full'),
      backup('F001', 'differential', [], { retained: true }),
    ]);
    expect(compare(conflict, conflict).diagnostics.map(({ code }) => code)).toContain(
      'conflicting-identity',
    );
  });
});
