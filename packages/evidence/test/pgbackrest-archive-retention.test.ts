import { describe, expect, it } from 'vitest';
import { comparePgBackRestArchiveRetention } from '../src/pgbackrest-archive-retention.js';
import type { PgBackRestArchiveRetentionInput } from '../src/pgbackrest-archive-retention.js';

const record = (
  stanza: string,
  repository: string,
  type: 'full' | 'diff' | 'incr',
  count: string,
  line: number,
) => ({ stanza, repository, type, count, source: { file: 'conf/pgbackrest.conf', line } });

const input = (
  records: PgBackRestArchiveRetentionInput['records'],
  effectiveDeclaration = true,
  scopes: PgBackRestArchiveRetentionInput['scopes'] = [],
): PgBackRestArchiveRetentionInput => ({ effectiveDeclaration, records, scopes });

describe('comparePgBackRestArchiveRetention', () => {
  it('classifies count reductions, increases and unchanged values within the same type', () => {
    const report = comparePgBackRestArchiveRetention({
      before: input([
        record('main', 'repo1', 'full', '4', 1),
        record('main', 'repo2', 'diff', '2', 2),
        record('other', 'repo1', 'incr', '5', 3),
      ]),
      after: input([
        record('main', 'repo1', 'full', '2', 11),
        record('main', 'repo2', 'diff', '3', 12),
        record('other', 'repo1', 'incr', '5', 13),
      ]),
    });
    expect(report.reductions.map(({ after }) => after.stanza)).toEqual(['main']);
    expect(report.increases.map(({ after }) => after.repository)).toEqual(['repo2']);
    expect(report.unchanged.map(({ after }) => after.stanza)).toEqual(['other']);
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.reductions[0]).toMatchObject({
      before: { count: 4, sources: [{ line: 1 }] },
      after: { count: 2, sources: [{ line: 11 }] },
    });
  });

  it('matches stanza and repository exactly, including same names in other stanzas', () => {
    const report = comparePgBackRestArchiveRetention({
      before: input([
        record('one', 'repo1', 'full', '4', 1),
        record('two', 'repo1', 'full', '8', 2),
      ]),
      after: input([
        record('one', 'repo1', 'full', '3', 3),
        record('two', 'repo1', 'full', '8', 4),
      ]),
    });
    expect(report.reductions).toHaveLength(1);
    expect(report.reductions[0]?.before.stanza).toBe('one');
    expect(report.unchanged[0]?.before.stanza).toBe('two');
  });

  it('marks type transitions incomparable even when the count changes', () => {
    const report = comparePgBackRestArchiveRetention({
      before: input([record('main', 'repo1', 'full', '4', 1)]),
      after: input([record('main', 'repo1', 'diff', '2', 2)]),
    });
    expect(report.incomparable[0]).toMatchObject({ reason: 'retention-type-changed' });
  });

  it('keeps malformed counts and conflicting records incomparable with their sources', () => {
    const report = comparePgBackRestArchiveRetention({
      before: input([
        record('bad', 'repo1', 'full', '04', 1),
        record('conflict', 'repo1', 'full', '2', 2),
      ]),
      after: input([
        record('bad', 'repo1', 'full', '3', 11),
        record('conflict', 'repo1', 'full', '3', 12),
        record('conflict', 'repo1', 'full', '4', 13),
      ]),
    });
    expect(report.incomparable.map(({ after }) => after.stanza)).toEqual(['bad', 'conflict']);
    expect(report.incomparable[0]?.reason).toBe('malformed-count');
    expect(report.incomparable[1]?.reason).toBe('conflicting-records');
    expect(report.incomparable[1]?.after.sources).toHaveLength(2);
  });

  it('does not interpret absent, omitted or inherited declarations without effective resolution', () => {
    const scope = [{ stanza: 'main', repository: 'repo1' }];
    const absent = comparePgBackRestArchiveRetention({
      before: input([], false, scope),
      after: input([], true, scope),
    });
    expect(absent.incomparable[0]?.reason).toBe('effective-declaration-unresolved');
    const inherited = comparePgBackRestArchiveRetention({
      before: input([], false, scope),
      after: input([record('main', 'repo1', 'full', '3', 4)], false, scope),
    });
    expect(inherited.incomparable[0]?.reason).toBe('effective-declaration-unresolved');
  });

  it('reports a resolved omission only when both sides declare effective resolution', () => {
    const scope = [{ stanza: 'main', repository: 'repo1' }];
    const report = comparePgBackRestArchiveRetention({
      before: input([], true, scope),
      after: input([], true, scope),
    });
    expect(report.unchanged[0]).toMatchObject({
      before: { setting: 'absent' },
      after: { setting: 'absent' },
    });
  });
});
