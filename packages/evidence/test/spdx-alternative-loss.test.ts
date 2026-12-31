import { describe, expect, it } from 'vitest';
import {
  compareSpdxAlternativeLoss,
  type SpdxAlternativeInventory,
} from '../src/spdx-alternative-loss.js';

const licenses = ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'GPL-2.0-only', 'ISC'];
const exceptions = ['Classpath-exception-2.0', 'LLVM-exception'];

function inventory(
  expression: string,
  origin: 'executed' | 'caller_claimed' | 'model_inferred' = 'executed',
): SpdxAlternativeInventory {
  return {
    observations: [{ name: 'component', version: '1', expression }],
    knownLicenses: licenses,
    knownExceptions: exceptions,
    provenance: { origin, tool: 'scanner', version: '1' },
  };
}

function compare(
  before: string,
  after: string,
  origin: 'executed' | 'caller_claimed' | 'model_inferred' = 'executed',
) {
  return compareSpdxAlternativeLoss({
    before: inventory(before, origin),
    after: inventory(after, origin),
  });
}

describe('compareSpdxAlternativeLoss', () => {
  it('treats reordered, absorbed, and distributed expressions as equivalent', () => {
    for (const [before, after] of [
      ['MIT OR Apache-2.0', 'Apache-2.0 OR MIT'],
      ['MIT OR (MIT AND Apache-2.0)', 'MIT'],
      ['MIT AND (Apache-2.0 OR BSD-3-Clause)', '(MIT AND Apache-2.0) OR (BSD-3-Clause AND MIT)'],
    ]) {
      const result = compare(before!, after!);
      expect(result.status).toBe('compared');
      expect(result.losses).toEqual([]);
      expect(result.summary.unchangedCount).toBe(1);
    }
  });

  it('reports the earlier disjunct that can no longer satisfy a narrowed expression', () => {
    const result = compare('MIT OR Apache-2.0', 'MIT AND Apache-2.0');
    expect(result.losses).toHaveLength(1);
    expect(result.losses[0]!.lostAlternatives).toEqual([['Apache-2.0'], ['MIT']]);
    expect(result.losses[0]!.retainedAlternatives).toEqual([]);
  });

  it('treats WITH license and exception as an indivisible atom', () => {
    const result = compare(
      'MIT OR GPL-2.0-only WITH Classpath-exception-2.0',
      'MIT OR GPL-2.0-only WITH LLVM-exception',
    );
    expect(result.losses[0]!.lostAlternatives).toEqual([
      ['GPL-2.0-only WITH Classpath-exception-2.0'],
    ]);
    expect(result.losses[0]!.retainedAlternatives).toEqual([['MIT']]);
  });

  it('preserves the normalizer evidence ceiling and unknown identifiers', () => {
    expect(compare('MIT OR ISC', 'MIT', 'caller_claimed').evidenceLevel).toBe('model_inferred');
    const result = compare('MIT OR Custom-1', 'MIT');
    expect(result.status).toBe('inconclusive');
    expect(result.inconclusive[0]!.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'unknown-identifier' }),
    );
  });

  it('returns bounded inconclusive results for malformed, missing, and combinatorial overflow inputs', () => {
    expect(compare('MIT OR', 'MIT').inconclusive[0]!.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'unsupported-expression' }),
    );
    expect(
      compareSpdxAlternativeLoss({ before: null, after: inventory('MIT') }).diagnostics,
    ).toEqual([{ code: 'missing-inventory', side: 'before' }]);
    const groups = Array.from(
      { length: 9 },
      (_, group) =>
        `(${Array.from({ length: 9 }, (_, item) => `${String.fromCharCode(65 + group)}${item}`).join(' OR ')})`,
    );
    const product = groups.join(' AND ');
    const overLimit = compareSpdxAlternativeLoss({
      before: inventory('MIT'),
      after: {
        ...inventory(product),
        knownLicenses: [
          ...licenses,
          ...Array.from(
            { length: 81 },
            (_, i) => `${String.fromCharCode(65 + Math.floor(i / 9))}${i % 9}`,
          ),
        ],
      },
    });
    expect(overLimit).toMatchObject({ summary: { inconclusiveCount: 1 } });
    expect(overLimit.inconclusive[0]!.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'alternative-limit' }),
    );
  });
});
