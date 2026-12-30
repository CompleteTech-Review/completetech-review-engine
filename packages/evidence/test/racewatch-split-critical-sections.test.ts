import { describe, expect, it } from 'vitest';
import { compareSplitCriticalSections } from '../src/racewatch-split-critical-sections.js';

const access = (
  operationId: string,
  kind: 'check' | 'update' | 'write' | 'read' | 'atomic',
  sectionId: string,
  locks: readonly string[],
  line: number,
  stateId = 'state-1',
) => ({ operationId, kind, sectionId, stateId, locks, file: 'src/cache.ts', line });
const pair = (
  sectionId: string,
  checkLocks: readonly string[],
  updateLocks: readonly string[],
  writer?: ReturnType<typeof access>,
  order: 'between' | 'outside' | 'ambiguous' = 'between',
  updateSectionId = sectionId,
) => ({
  pairId: 'check-update-1',
  stateId: 'state-1',
  check: access('check-1', 'check', sectionId, checkLocks, 10),
  update: access('update-1', 'update', updateSectionId, updateLocks, 20),
  writers: writer ? [{ access: writer, order, concurrent: true }] : [],
});
const revision = (...pairs: ReturnType<typeof pair>[]) => ({ complete: true, pairs });
const compare = (before: unknown, after: unknown) =>
  compareSplitCriticalSections({ before: before as never, after: after as never });

describe('RaceWatch split critical sections', () => {
  it('reports an intervening writer when a common lock is released in a split section', () => {
    const result = compare(
      revision(pair('section-old', ['mutex'], ['mutex'])),
      revision(
        pair(
          'check-section',
          ['mutex'],
          [],
          access('writer-1', 'write', 'writer-section', [], 30),
          'between',
          'update-section',
        ),
      ),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'split-lock-window',
          pairId: 'check-update-1',
          stateId: 'state-1',
          lockId: 'mutex',
          writerOperationId: 'writer-1',
          check: { file: 'src/cache.ts', line: 10 },
          update: { file: 'src/cache.ts', line: 20 },
          writer: { file: 'src/cache.ts', line: 30 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report when an outer common lock remains held across the dependent update', () => {
    const result = compare(
      revision(pair('old', ['outer', 'inner'], ['outer', 'inner'])),
      revision(
        pair(
          'check-section',
          ['outer'],
          ['outer'],
          access('writer-1', 'write', 'writer-section', [], 30),
          'between',
          'update-section',
        ),
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('requires the identified concurrent writer to target the same state and write it', () => {
    const before = revision(pair('old', ['mutex'], ['mutex']));
    const unrelated = pair(
      'new',
      ['mutex'],
      [],
      access('writer-1', 'write', 'writer-section', [], 30, 'other-state'),
      'between',
      'update-section',
    );
    const result = compare(before, revision(unrelated));
    expect(result.diagnostics).toEqual([]);
  });

  it('does not report a read-only peer as a writer', () => {
    const writer = access('peer-1', 'read', 'peer-section', [], 30);
    const result = compare(
      revision(pair('old', ['mutex'], ['mutex'])),
      revision(pair('new', ['mutex'], [], writer, 'between', 'update-section')),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive when writer ordering is ambiguous', () => {
    const result = compare(
      revision(pair('old', ['mutex'], ['mutex'])),
      revision(
        pair(
          'new',
          ['mutex'],
          [],
          access('writer-1', 'write', 'writer-section', [], 30),
          'ambiguous',
          'update-section',
        ),
      ),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('keeps incomplete revisions and unsupported atomic observations inconclusive', () => {
    const full = revision(pair('old', ['mutex'], ['mutex']));
    expect(
      compare(full, { ...revision(pair('new', ['mutex'], [])), complete: false }),
    ).toMatchObject({
      status: 'inconclusive',
    });
    const atomic = {
      ...pair('new', ['mutex'], []),
      update: { ...access('update-1', 'update', 'new', [], 20), atomic: true },
    };
    expect(compare(full, revision(atomic as ReturnType<typeof pair>))).toMatchObject({
      status: 'inconclusive',
    });

    const atomicCheck = {
      ...pair('new', ['mutex'], []),
      check: access('check-1', 'atomic', 'new-check', ['mutex'], 10),
    };
    expect(compare(full, revision(atomicCheck as ReturnType<typeof pair>))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const atomicUpdate = {
      ...pair('new', ['mutex'], []),
      update: access('update-1', 'atomic', 'new-update', [], 20),
    };
    expect(compare(full, revision(atomicUpdate as ReturnType<typeof pair>))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('requires stable operation identities across complete revisions', () => {
    const after = pair('new', ['mutex'], []);
    after.update.operationId = 'changed-update';
    expect(compare(revision(pair('old', ['mutex'], ['mutex'])), revision(after))).toMatchObject({
      status: 'inconclusive',
    });
  });
});
