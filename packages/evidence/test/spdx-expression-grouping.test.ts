import { describe, expect, it } from 'vitest';
import {
  compareSpdxExpressionGroupings,
  type SpdxExpressionInventory,
} from '../src/spdx-expression-grouping.js';

const KNOWN_LICENSES = [
  'MIT',
  'Apache-2.0',
  'BSD-3-Clause',
  'GPL-2.0-only',
  'LGPL-2.1-only',
  'ISC',
] as const;

const KNOWN_EXCEPTIONS = ['Classpath-exception-2.0', 'LLVM-exception'] as const;

function inventory(
  observations: readonly { name: string; version: string; expression: string }[],
  origin: 'executed' | 'caller_claimed' | 'model_inferred' = 'executed',
): SpdxExpressionInventory {
  return {
    observations,
    knownLicenses: [...KNOWN_LICENSES],
    knownExceptions: [...KNOWN_EXCEPTIONS],
    provenance: { origin, tool: 'scancode', version: '32.0.0' },
  };
}

describe('compareSpdxExpressionGroupings', () => {
  it('ignores ordering within equivalent associative groups and redundant parentheses', () => {
    const result = compareSpdxExpressionGroupings({
      before: inventory([
        { name: 'alpha', version: '1.0.0', expression: '(MIT AND Apache-2.0) AND BSD-3-Clause' },
        { name: 'beta', version: '2.0.0', expression: '((MIT) OR (Apache-2.0 OR ISC))' },
        { name: 'gamma', version: '0.1.0', expression: '((MIT))' },
        {
          name: 'delta',
          version: '1.2.3',
          expression: 'MIT AND GPL-2.0-only WITH Classpath-exception-2.0',
        },
      ]),
      after: inventory([
        { name: 'alpha', version: '1.0.0', expression: 'BSD-3-Clause AND (MIT AND Apache-2.0)' },
        { name: 'beta', version: '2.0.0', expression: '(ISC OR MIT) OR Apache-2.0' },
        { name: 'gamma', version: '0.1.0', expression: 'MIT' },
        {
          name: 'delta',
          version: '1.2.3',
          expression: 'GPL-2.0-only WITH Classpath-exception-2.0 AND MIT',
        },
      ]),
    });

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.changes).toEqual([]);
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.summary).toEqual({
      comparedCount: 4,
      changedCount: 0,
      unchangedCount: 4,
      inconclusiveCount: 0,
      unmatchedCount: 0,
    });
  });

  it('detects nested alternative regrouping that preserves the token inventory', () => {
    const result = compareSpdxExpressionGroupings({
      before: inventory([
        { name: 'widget', version: '1.0.0', expression: '(MIT OR Apache-2.0) AND GPL-2.0-only' },
      ]),
      after: inventory([
        { name: 'widget', version: '1.0.0', expression: 'MIT OR (Apache-2.0 AND GPL-2.0-only)' },
      ]),
    });

    expect(result.status).toBe('compared');
    expect(result.changes).toHaveLength(1);
    const change = result.changes[0]!;
    expect(change.name).toBe('widget');
    expect(change.version).toBe('1.0.0');
    expect(change.before.canonical).toBe('(Apache-2.0 OR MIT) AND GPL-2.0-only');
    expect(change.before.tree).toEqual({
      type: 'and',
      operands: [
        {
          type: 'or',
          operands: [
            { type: 'license', id: 'Apache-2.0' },
            { type: 'license', id: 'MIT' },
          ],
        },
        { type: 'license', id: 'GPL-2.0-only' },
      ],
    });
    expect(change.after.canonical).toBe('Apache-2.0 AND GPL-2.0-only OR MIT');
    expect(change.after.tree).toEqual({
      type: 'or',
      operands: [
        {
          type: 'and',
          operands: [
            { type: 'license', id: 'Apache-2.0' },
            { type: 'license', id: 'GPL-2.0-only' },
          ],
        },
        { type: 'license', id: 'MIT' },
      ],
    });
  });

  it('preserves WITH exception attachments and detects when an exception moves to another license', () => {
    const result = compareSpdxExpressionGroupings({
      before: inventory([
        {
          name: 'runtime',
          version: '3.0.0',
          expression: 'GPL-2.0-only WITH Classpath-exception-2.0 AND MIT',
        },
      ]),
      after: inventory([
        {
          name: 'runtime',
          version: '3.0.0',
          expression: 'GPL-2.0-only AND MIT WITH Classpath-exception-2.0',
        },
      ]),
    });

    expect(result.status).toBe('compared');
    expect(result.changes).toHaveLength(1);
    const change = result.changes[0]!;
    expect(change.before.canonical).toBe('GPL-2.0-only WITH Classpath-exception-2.0 AND MIT');
    expect(change.after.canonical).toBe('GPL-2.0-only AND MIT WITH Classpath-exception-2.0');
    expect(change.before.tree).toEqual({
      type: 'and',
      operands: [
        {
          type: 'with',
          license: 'GPL-2.0-only',
          exception: 'Classpath-exception-2.0',
        },
        { type: 'license', id: 'MIT' },
      ],
    });
    expect(change.after.tree).toEqual({
      type: 'and',
      operands: [
        { type: 'license', id: 'GPL-2.0-only' },
        {
          type: 'with',
          license: 'MIT',
          exception: 'Classpath-exception-2.0',
        },
      ],
    });
  });

  it('distinguishes AND requirements from OR choices and mixed operator precedence', () => {
    const result = compareSpdxExpressionGroupings({
      before: inventory([
        { name: 'mixed', version: '1.0.0', expression: 'MIT AND (Apache-2.0 OR BSD-3-Clause)' },
        { name: 'simple', version: '1.0.0', expression: 'MIT AND Apache-2.0' },
      ]),
      after: inventory([
        { name: 'mixed', version: '1.0.0', expression: 'MIT AND Apache-2.0 OR BSD-3-Clause' },
        { name: 'simple', version: '1.0.0', expression: 'MIT OR Apache-2.0' },
      ]),
    });

    expect(result.status).toBe('compared');
    expect(result.changes.map((c) => [c.name, c.before.canonical, c.after.canonical])).toEqual([
      ['mixed', '(Apache-2.0 OR BSD-3-Clause) AND MIT', 'Apache-2.0 AND MIT OR BSD-3-Clause'],
      ['simple', 'Apache-2.0 AND MIT', 'Apache-2.0 OR MIT'],
    ]);
  });

  it('returns inconclusive without throwing when either or both inventories are missing', () => {
    const sample = inventory([{ name: 'a', version: '1', expression: 'MIT' }]);

    const missingBefore = compareSpdxExpressionGroupings({ after: sample });
    expect(missingBefore.status).toBe('inconclusive');
    expect(missingBefore.evidenceLevel).toBe('model_inferred');
    expect(missingBefore.changes).toEqual([]);
    expect(missingBefore.diagnostics).toEqual([{ code: 'missing-inventory', side: 'before' }]);

    const missingAfter = compareSpdxExpressionGroupings({ before: sample, after: null });
    expect(missingAfter.status).toBe('inconclusive');
    expect(missingAfter.evidenceLevel).toBe('model_inferred');
    expect(missingAfter.changes).toEqual([]);
    expect(missingAfter.diagnostics).toEqual([{ code: 'missing-inventory', side: 'after' }]);

    const missingBoth = compareSpdxExpressionGroupings({});
    expect(missingBoth.status).toBe('inconclusive');
    expect(missingBoth.diagnostics).toEqual([
      { code: 'missing-inventory', side: 'before' },
      { code: 'missing-inventory', side: 'after' },
    ]);
  });

  it('marks excessively nested or unsupported expressions inconclusive', () => {
    const tooDeep = `${'('.repeat(33)}MIT${')'.repeat(33)}`;
    const result = compareSpdxExpressionGroupings({
      before: inventory([
        { name: 'deep', version: '1.0.0', expression: tooDeep },
        { name: 'legacy', version: '1.0.0', expression: 'MIT+' },
        { name: 'custom', version: '1.0.0', expression: 'LicenseRef-local' },
      ]),
      after: inventory([
        { name: 'deep', version: '1.0.0', expression: 'MIT' },
        { name: 'legacy', version: '1.0.0', expression: 'MIT' },
        { name: 'custom', version: '1.0.0', expression: 'MIT' },
      ]),
    });

    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        name: 'custom',
        version: '1.0.0',
        diagnostics: [
          { code: 'unsupported-expression', side: 'before', expression: 'LicenseRef-local' },
        ],
      },
      {
        name: 'deep',
        version: '1.0.0',
        diagnostics: [{ code: 'unsupported-expression', side: 'before', expression: tooDeep }],
      },
      {
        name: 'legacy',
        version: '1.0.0',
        diagnostics: [{ code: 'unsupported-expression', side: 'before', expression: 'MIT+' }],
      },
    ]);
    expect(result.summary.inconclusiveCount).toBe(3);
  });

  it('marks unknown license or exception identifiers inconclusive', () => {
    const result = compareSpdxExpressionGroupings({
      before: inventory([{ name: 'pkg', version: '1.0.0', expression: 'MIT' }]),
      after: inventory([
        { name: 'pkg', version: '1.0.0', expression: 'Unknown OR MIT WITH Mystery' },
      ]),
    });

    expect(result.changes).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        name: 'pkg',
        version: '1.0.0',
        diagnostics: [
          {
            code: 'unknown-identifier',
            side: 'after',
            diagnostics: [
              { code: 'unknown-license', identifier: 'Unknown' },
              { code: 'unknown-exception', identifier: 'Mystery' },
            ],
          },
        ],
      },
    ]);
  });

  it('treats conflicting duplicate observations for the same component as ambiguous and collapses equivalent duplicates', () => {
    const result = compareSpdxExpressionGroupings({
      before: inventory([
        { name: 'conflict', version: '1.0.0', expression: 'MIT AND Apache-2.0' },
        { name: 'conflict', version: '1.0.0', expression: 'MIT OR Apache-2.0' },
        { name: 'agree', version: '1.0.0', expression: 'MIT AND Apache-2.0' },
        { name: 'agree', version: '1.0.0', expression: 'Apache-2.0 AND MIT' },
      ]),
      after: inventory([
        { name: 'conflict', version: '1.0.0', expression: 'MIT AND Apache-2.0' },
        { name: 'agree', version: '1.0.0', expression: 'Apache-2.0 OR MIT' },
      ]),
    });

    expect(result.inconclusive).toEqual([
      {
        name: 'conflict',
        version: '1.0.0',
        diagnostics: [{ code: 'ambiguous-observation', side: 'before' }],
      },
    ]);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]!.name).toBe('agree');
    expect(result.changes[0]!.before.canonical).toBe('Apache-2.0 AND MIT');
    expect(result.changes[0]!.after.canonical).toBe('Apache-2.0 OR MIT');
  });

  it('canonicalizes long flat associative chains without stack overflow', () => {
    const longBefore = Array.from({ length: 120 }, (_, i) =>
      i % 2 === 0 ? 'MIT' : 'Apache-2.0',
    ).join(' AND ');
    const longAfter = [
      ...Array.from({ length: 60 }, () => 'Apache-2.0'),
      ...Array.from({ length: 60 }, () => 'MIT'),
    ].join(' AND ');

    const result = compareSpdxExpressionGroupings({
      before: inventory([{ name: 'long', version: '1.0.0', expression: longBefore }]),
      after: inventory([{ name: 'long', version: '1.0.0', expression: longAfter }]),
    });

    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([]);
    expect(result.inconclusive).toEqual([]);
    expect(result.summary.unchangedCount).toBe(1);
  });

  it('preserves the weaker evidence level and ignores unmatched components', () => {
    const result = compareSpdxExpressionGroupings({
      before: inventory(
        [
          { name: 'only-before', version: '1.0.0', expression: 'MIT' },
          { name: 'shared', version: '1.0.0', expression: 'MIT AND Apache-2.0' },
        ],
        'executed',
      ),
      after: inventory(
        [
          { name: 'only-after', version: '1.0.0', expression: 'ISC' },
          { name: 'shared', version: '1.0.0', expression: 'MIT OR Apache-2.0' },
        ],
        'caller_claimed',
      ),
    });

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]!.name).toBe('shared');
    expect(result.summary).toEqual({
      comparedCount: 1,
      changedCount: 1,
      unchangedCount: 0,
      inconclusiveCount: 0,
      unmatchedCount: 2,
    });
  });

  it('does not mutate its inputs', () => {
    const before = inventory([
      { name: 'pkg', version: '1.0.0', expression: '(MIT OR Apache-2.0) AND BSD-3-Clause' },
    ]);
    const after = inventory([
      { name: 'pkg', version: '1.0.0', expression: 'MIT OR (Apache-2.0 AND BSD-3-Clause)' },
    ]);
    const snapshot = structuredClone({ before, after });

    compareSpdxExpressionGroupings({ before, after });

    expect({ before, after }).toEqual(snapshot);
  });
});
