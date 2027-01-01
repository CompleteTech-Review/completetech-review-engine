import { describe, expect, it } from 'vitest';
import {
  detectCloneFamilyFileConcentration as detect,
  type CloneConcentrationSnapshot,
} from '../src/clone-family-file-concentration.js';

const provenance = { toolName: 'jscpd', toolVersion: '4.0.5', tier: 0 as const };
const span = (path: string, start: number, end: number) => ({ path, start, end });
const snapshot = (
  families: CloneConcentrationSnapshot['families'],
  complete = true,
): CloneConcentrationSnapshot => ({ complete, families, provenance, origin: 'executed' });

describe('clone family file concentration', () => {
  it('reports newly majority coverage with unioned spans and raw line counts', () => {
    const result = detect(
      snapshot([{ id: 'family', spans: [span('a.ts', 1, 5), span('b.ts', 1, 5)] }]),
      snapshot([
        { id: 'family', spans: [span('a.ts', 1, 8), span('a.ts', 5, 10), span('b.ts', 1, 8)] },
      ]),
    );
    expect(result).toMatchObject({
      complete: true,
      diagnostics: [
        {
          familyId: 'family',
          path: 'a.ts',
          base: { numerator: 5, denominator: 10, spans: [span('a.ts', 1, 5)] },
          head: { numerator: 10, denominator: 18, spans: [span('a.ts', 1, 10)] },
        },
      ],
    });
  });

  it('uses strict greater than half, omits equal halves, and requires a new concentration', () => {
    const base = snapshot([
      { id: 'equal', spans: [span('a', 1, 5), span('b', 1, 5)] },
      { id: 'already', spans: [span('a', 20, 30), span('b', 20, 25)] },
    ]);
    const head = snapshot([
      { id: 'equal', spans: [span('a', 1, 5), span('b', 1, 5)] },
      { id: 'already', spans: [span('a', 20, 30), span('b', 20, 25)] },
    ]);
    expect(detect(base, head)).toMatchObject({ complete: true, diagnostics: [] });
  });

  it('keeps exact fraction boundaries and detects moved coverage with stable family IDs', () => {
    const result = detect(
      snapshot([{ id: 'moved', spans: [span('old.ts', 1, 6), span('other.ts', 1, 6)] }]),
      snapshot([{ id: 'moved', spans: [span('new.ts', 40, 51), span('other.ts', 1, 6)] }]),
    );
    expect(result).toMatchObject({
      complete: true,
      diagnostics: [
        {
          path: 'new.ts',
          base: { numerator: 0, denominator: 12 },
          head: { numerator: 12, denominator: 18, spans: [span('new.ts', 40, 51)] },
        },
      ],
    });
  });

  it('is deterministic under family and span permutations and duplicate fragments', () => {
    const one = detect(
      snapshot([
        { id: 'b', spans: [span('z', 1, 3), span('a', 1, 8), span('a', 5, 10)] },
        { id: 'a', spans: [span('x', 1, 2)] },
      ]),
      snapshot([
        { id: 'b', spans: [span('z', 1, 3), span('a', 1, 8), span('a', 5, 10), span('a', 1, 8)] },
        { id: 'a', spans: [span('x', 1, 2)] },
      ]),
    );
    const two = detect(
      snapshot([
        { id: 'a', spans: [span('x', 1, 2)] },
        { id: 'b', spans: [span('a', 5, 10), span('z', 1, 3), span('a', 1, 8)] },
      ]),
      snapshot([
        { id: 'a', spans: [span('x', 1, 2)] },
        { id: 'b', spans: [span('a', 1, 8), span('a', 1, 8), span('z', 1, 3), span('a', 5, 10)] },
      ]),
    );
    expect(one).toEqual(two);
  });

  it('returns no claims for incomplete scans and rejects malformed, sparse, or mismatched inputs', () => {
    const good = snapshot([{ id: 'x', spans: [span('a', 1, 3)] }]);
    expect(detect(snapshot([], false), good)).toEqual({
      complete: false,
      reason: 'incomplete_snapshot',
      evidenceCeiling: 'static_tool',
      diagnostics: [],
    });
    for (const bad of [
      snapshot([{ id: 'x', spans: [span('../escape', 1, 3)] }]),
      snapshot([{ id: 'x', spans: [span('a', 0, 3)] }]),
      snapshot([{ id: 'x', spans: [span('a', 4, 3)] }]),
      snapshot([
        { id: 'x', spans: [span('a', 1, 3)] },
        { id: 'x', spans: [] },
      ]),
      { ...good, origin: 'caller_claimed' as const },
      { ...good, provenance: { ...provenance, toolName: 'other' } },
      { ...good, provenance: { ...provenance, toolVersion: 'different' } },
    ])
      expect(() => detect(good, bad)).toThrow();
    const sparse = new Array(1);
    expect(() =>
      detect(good, snapshot(sparse as unknown as CloneConcentrationSnapshot['families'])),
    ).toThrow('Evidence normalization invalid_input');
  });
});
