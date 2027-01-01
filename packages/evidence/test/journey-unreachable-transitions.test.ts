import { describe, expect, it } from 'vitest';
import { compareJourneyUnreachableTransitions } from '../src/journey-unreachable-transitions.js';

const source = (line: number) => ({ path: 'src/flow.ts', line, column: 1 });
const branch = (
  id: string,
  targetState: string,
  guard: { kind: 'always' } | { kind: 'equals'; field: string; value: string },
  line: number,
) => ({
  id,
  sourceState: 'start',
  eventId: 'submit',
  targetState,
  guard,
  source: source(line),
});
const inventory = (...branches: ReturnType<typeof branch>[]) => ({
  complete: true,
  firstMatchSemantics: true,
  branches,
  domains: [{ field: 'choice', values: ['a', 'b'], complete: true }],
});
const compare = (before: unknown, after: unknown) =>
  compareJourneyUnreachableTransitions({ before: before as never, after: after as never });
const diagnostic = (id: string) => ({
  code: 'transition-shadowed',
  transitionId: id,
  sourceState: 'start',
  eventId: 'submit',
  targetState: 'done',
  beforeSource: source(2),
  afterSource: source(12),
  evidenceLevel: 'model_inferred',
});

describe('JourneyWise retained transition reachability', () => {
  it('finds a retained branch shadowed by an earlier unconditional branch', () => {
    expect(
      compare(
        inventory(branch('fallback', 'done', { kind: 'equals', field: 'choice', value: 'b' }, 2)),
        inventory(
          branch('all', 'other', { kind: 'always' }, 11),
          branch('fallback', 'done', { kind: 'equals', field: 'choice', value: 'b' }, 12),
        ),
      ).diagnostics,
    ).toEqual([diagnostic('fallback')]);
  });

  it('does not report partial overlap while one domain value remains selectable', () => {
    const result = compare(
      inventory(
        branch('a', 'done', { kind: 'equals', field: 'choice', value: 'a' }, 2),
        branch('b', 'done', { kind: 'equals', field: 'choice', value: 'b' }, 3),
      ),
      inventory(
        branch('new-a', 'other', { kind: 'equals', field: 'choice', value: 'a' }, 10),
        branch('b', 'done', { kind: 'equals', field: 'choice', value: 'b' }, 12),
      ),
    );
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('keeps disjoint event identities independent', () => {
    const before = inventory(
      branch('retained', 'done', { kind: 'equals', field: 'choice', value: 'a' }, 2),
    );
    const after = inventory(branch('new', 'other', { kind: 'always' }, 10), {
      ...branch('retained', 'done', { kind: 'equals', field: 'choice', value: 'a' }, 12),
      eventId: 'cancel',
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('honors reordered alternatives and reports the branch moved behind a covering branch', () => {
    expect(
      compare(
        inventory(
          branch('retained', 'done', { kind: 'equals', field: 'choice', value: 'a' }, 2),
          branch('other', 'other', { kind: 'equals', field: 'choice', value: 'b' }, 3),
        ),
        inventory(
          branch('other', 'other', { kind: 'always' }, 10),
          branch('retained', 'done', { kind: 'equals', field: 'choice', value: 'a' }, 12),
        ),
      ).diagnostics,
    ).toEqual([diagnostic('retained')]);
  });

  it('uses exact renamed state identities and preserves source locations', () => {
    const before = inventory(
      branch('retained', 'done', { kind: 'equals', field: 'choice', value: 'a' }, 2),
    );
    const renamed = {
      ...branch('retained', 'done', { kind: 'equals', field: 'choice', value: 'a' }, 12),
      sourceState: 'renamed',
    };
    expect(
      compare(before, inventory(branch('all', 'other', { kind: 'always' }, 10), renamed))
        .diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for opaque guards, partial inventories, incomplete or incomparable domains', () => {
    const base = inventory(
      branch('retained', 'done', { kind: 'equals', field: 'choice', value: 'a' }, 2),
    );
    const opaque = inventory({
      ...branch('retained', 'done', { kind: 'equals', field: 'choice', value: 'a' }, 12),
      guard: { kind: 'opaque' },
    } as never);
    const incomplete = { ...base, complete: false };
    const partialDomain = { ...base, domains: [{ ...base.domains[0]!, complete: false }] };
    for (const after of [opaque, incomplete, partialDomain])
      expect(compare(base, after)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
  });

  it('handles large bounded inventories deterministically without mutating inputs', () => {
    const branches = Array.from({ length: 4_000 }, (_, index) => ({
      ...branch(
        `b${index}`,
        `t${index}`,
        { kind: 'equals' as const, field: 'choice', value: index % 2 ? 'b' : 'a' },
        index + 1,
      ),
      sourceState: `s${index}`,
      eventId: `e${index}`,
    }));
    const before = inventory(...branches);
    const after = { ...inventory(...branches), branches: [...branches].reverse() };
    const snapshot = structuredClone({ before, after });
    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(compare(before, after)).toEqual(result);
    expect({ before, after }).toEqual(snapshot);
  });
});
