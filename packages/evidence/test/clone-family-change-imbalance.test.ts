import { describe, expect, it } from 'vitest';
import { compareCloneFamilyChangeImbalance } from '../src/clone-family-change-imbalance.js';
import type { CloneFamilyMemberSnapshot } from '../src/clone-family-change-imbalance.js';

const digest = (n: string) => `sha256:${n.repeat(64)}`;
const member = (
  memberId: string,
  path: string,
  start: number,
  contentDigest: string,
  familyId = 'family-a',
): CloneFamilyMemberSnapshot => ({
  familyId,
  memberId,
  block: { path, start, end: start + 2 },
  contentDigest,
});
const snapshot = (members: CloneFamilyMemberSnapshot[], complete = true) => ({ complete, members });
const lines = (...ranges: { path: string; start: number; end: number }[]) => ({
  complete: true,
  files: [...new Set(ranges.map(({ path }) => path))].map((path) => ({
    path,
    lines: ranges.filter((range) => range.path === path).map(({ start, end }) => ({ start, end })),
  })),
});

describe('clone family change imbalance', () => {
  it('recognizes a full synchronized edit as balanced', () => {
    const result = compareCloneFamilyChangeImbalance({
      base: snapshot([
        member('one', 'a.ts', 1, digest('a')),
        member('two', 'b.ts', 4, digest('a')),
      ]),
      head: snapshot([
        member('one', 'a.ts', 1, digest('b')),
        member('two', 'b.ts', 4, digest('b')),
      ]),
      changedLines: lines({ path: 'a.ts', start: 2, end: 2 }, { path: 'b.ts', start: 5, end: 5 }),
    });
    expect(result).toMatchObject({
      complete: true,
      evidenceCeiling: 'static_tool',
      observations: [
        {
          status: 'balanced',
          changedMembers: [
            { memberId: 'one', changed: true },
            { memberId: 'two', changed: true },
          ],
          untouchedSiblings: [],
        },
      ],
    });
  });

  it('identifies the one changed copy and untouched moved sibling locations in a three member family', () => {
    const result = compareCloneFamilyChangeImbalance({
      base: snapshot([
        member('one', 'a.ts', 1, digest('a')),
        member('two', 'b.ts', 4, digest('a')),
        member('three', 'c.ts', 7, digest('a')),
      ]),
      head: snapshot([
        member('one', 'a.ts', 101, digest('b')),
        member('two', 'b.ts', 104, digest('a')),
        member('three', 'c.ts', 107, digest('a')),
      ]),
      changedLines: lines({ path: 'a.ts', start: 102, end: 102 }),
    });
    expect(result).toMatchObject({
      observations: [
        {
          status: 'imbalanced',
          changedMembers: [
            { memberId: 'one', block: { path: 'a.ts', start: 101 }, changedLinesOverlap: true },
          ],
          untouchedSiblings: [
            { memberId: 'three', block: { path: 'c.ts', start: 107 }, changed: false },
            { memberId: 'two', block: { path: 'b.ts', start: 104 }, changed: false },
          ],
        },
      ],
    });
  });

  it('keeps two distinct edits balanced because every surviving copy changed', () => {
    const result = compareCloneFamilyChangeImbalance({
      base: snapshot([
        member('one', 'a.ts', 1, digest('a')),
        member('two', 'b.ts', 4, digest('a')),
      ]),
      head: snapshot([
        member('one', 'a.ts', 1, digest('b')),
        member('two', 'b.ts', 4, digest('c')),
      ]),
      changedLines: lines({ path: 'a.ts', start: 1, end: 1 }, { path: 'b.ts', start: 4, end: 4 }),
    });
    expect(result).toMatchObject({
      observations: [
        {
          status: 'balanced',
          changedMembers: [{ memberId: 'one' }, { memberId: 'two' }],
          untouchedSiblings: [],
        },
      ],
    });
  });

  it('requires identical starting content and records added or removed family members', () => {
    const baseline = compareCloneFamilyChangeImbalance({
      base: snapshot([
        member('one', 'a.ts', 1, digest('a')),
        member('two', 'b.ts', 4, digest('b')),
      ]),
      head: snapshot([
        member('one', 'a.ts', 1, digest('a')),
        member('two', 'b.ts', 4, digest('b')),
      ]),
      changedLines: lines(),
    });
    expect(baseline).toMatchObject({ observations: [{ status: 'baseline-mismatch' }] });
    const membership = compareCloneFamilyChangeImbalance({
      base: snapshot([
        member('one', 'a.ts', 1, digest('a')),
        member('two', 'b.ts', 4, digest('a')),
        member('gone', 'c.ts', 7, digest('a')),
      ]),
      head: snapshot([
        member('one', 'a.ts', 1, digest('a')),
        member('two', 'b.ts', 4, digest('a')),
        member('new', 'd.ts', 10, digest('a')),
      ]),
      changedLines: lines(),
    });
    expect(membership).toMatchObject({
      observations: [{ status: 'balanced', addedMemberIds: ['new'], removedMemberIds: ['gone'] }],
    });
  });

  it('suppresses conclusions for partial scans and changed content without matching changed lines', () => {
    const base = snapshot([
      member('one', 'a.ts', 1, digest('a')),
      member('two', 'b.ts', 4, digest('a')),
    ]);
    const head = snapshot([
      member('one', 'a.ts', 1, digest('b')),
      member('two', 'b.ts', 4, digest('a')),
    ]);
    expect(
      compareCloneFamilyChangeImbalance({
        base: snapshot(base.members, false),
        head,
        changedLines: lines(),
      }),
    ).toMatchObject({ complete: false, reason: 'partial_scan', observations: [] });
    expect(compareCloneFamilyChangeImbalance({ base, head, changedLines: lines() })).toMatchObject({
      complete: false,
      reason: 'ambiguous_mapping',
      observations: [],
    });
  });

  it('rejects duplicate identities, duplicate locations and malformed digests', () => {
    const one = member('one', 'a.ts', 1, digest('a'));
    const two = member('two', 'b.ts', 4, digest('a'));
    const head = snapshot([one, two]);
    for (const members of [
      [one, one],
      [one, { ...two, block: one.block }],
      [one, { ...two, contentDigest: 'not-a-digest' }],
    ]) {
      expect(() =>
        compareCloneFamilyChangeImbalance({ base: snapshot(members), head, changedLines: lines() }),
      ).toThrow('invalid_input');
    }
  });
});
