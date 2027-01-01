import { describe, expect, it } from 'vitest';
import {
  compareSpdxAlternativeBundleLoss,
  SPDX_ALTERNATIVE_BUNDLE_LOSS_VERSION,
  type SpdxLicenseBundleCandidate,
} from '../src/spdx-alternative-bundle-loss.js';
import type { SpdxExpressionInventory } from '../src/spdx-expression-grouping.js';

function row(expression: string, name = 'pkg', version = '1.0.0') {
  return { name, version, expression };
}

function inventory(
  observations: SpdxExpressionInventory['observations'],
  origin: SpdxExpressionInventory['provenance']['origin'] = 'executed',
  knownLicenses: readonly string[] = [
    'MIT',
    'ISC',
    'Apache-2.0',
    'BSD-3-Clause',
    'GPL-2.0-only',
    'LGPL-2.1-only',
  ],
  knownExceptions: readonly string[] = ['Classpath-exception-2.0', 'LLVM-exception'],
): SpdxExpressionInventory {
  return {
    observations,
    knownLicenses,
    knownExceptions,
    provenance: { origin, tool: 'scancode', version: '32.0.0' },
  };
}

function atom(license: string, exception?: string) {
  return exception === undefined ? { license } : { license, exception };
}

function choice(name: string, version: string, licenses: readonly ReturnType<typeof atom>[]) {
  return { name, version, licenses };
}

describe('compareSpdxAlternativeBundleLoss', () => {
  it('reports newly lost cross-component combinations even when each component still admits a choice', () => {
    const before = inventory([
      row('MIT OR Apache-2.0', 'alpha', '1.0.0'),
      row('MIT OR Apache-2.0', 'beta', '2.0.0'),
    ]);
    const after = inventory([row('Apache-2.0', 'alpha', '1.0.0'), row('MIT', 'beta', '2.0.0')]);
    const candidates: SpdxLicenseBundleCandidate[] = [
      {
        id: 'all-mit',
        choices: [choice('alpha', '1.0.0', [atom('MIT')]), choice('beta', '2.0.0', [atom('MIT')])],
      },
      {
        id: 'all-apache',
        choices: [
          choice('alpha', '1.0.0', [atom('Apache-2.0')]),
          choice('beta', '2.0.0', [atom('Apache-2.0')]),
        ],
      },
      {
        id: 'split-apache-mit',
        choices: [
          choice('alpha', '1.0.0', [atom('Apache-2.0')]),
          choice('beta', '2.0.0', [atom('MIT')]),
        ],
      },
      {
        id: 'split-mit-apache',
        choices: [
          choice('alpha', '1.0.0', [atom('MIT')]),
          choice('beta', '2.0.0', [atom('Apache-2.0')]),
        ],
      },
    ];

    const result = compareSpdxAlternativeBundleLoss({ before, after, candidates });

    expect(result.validatorVersion).toBe(SPDX_ALTERNATIVE_BUNDLE_LOSS_VERSION);
    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusiveCandidates).toEqual([]);
    expect(result.lostCandidates).toEqual([
      {
        id: 'all-apache',
        failingComponents: [{ name: 'beta', version: '2.0.0' }],
      },
      {
        id: 'all-mit',
        failingComponents: [{ name: 'alpha', version: '1.0.0' }],
      },
      {
        id: 'split-mit-apache',
        failingComponents: [
          { name: 'alpha', version: '1.0.0' },
          { name: 'beta', version: '2.0.0' },
        ],
      },
    ]);
    expect(result.summary).toEqual({
      candidateCount: 4,
      evaluatedCount: 4,
      retainedCount: 1,
      lostCount: 3,
      unaffectedCount: 0,
      inconclusiveCount: 0,
    });
  });

  it('preserves grouped AND/OR semantics and treats equivalent regroupings as retained', () => {
    const before = inventory([
      row('MIT AND (ISC OR Apache-2.0)', 'core', '1.0.0'),
      row('BSD-3-Clause OR ISC', 'util', '1.0.0'),
    ]);
    const afterEquivalent = inventory([
      row('(Apache-2.0 AND MIT) OR (MIT AND ISC)', 'core', '1.0.0'),
      row('ISC OR BSD-3-Clause', 'util', '1.0.0'),
    ]);
    const candidates: SpdxLicenseBundleCandidate[] = [
      {
        id: 'mit-isc',
        choices: [
          choice('core', '1.0.0', [atom('MIT'), atom('ISC')]),
          choice('util', '1.0.0', [atom('ISC')]),
        ],
      },
      {
        id: 'mit-apache-bsd',
        choices: [
          choice('core', '1.0.0', [atom('MIT'), atom('Apache-2.0')]),
          choice('util', '1.0.0', [atom('BSD-3-Clause')]),
        ],
      },
      {
        id: 'only-mit-fails-and',
        choices: [choice('core', '1.0.0', [atom('MIT')]), choice('util', '1.0.0', [atom('ISC')])],
      },
    ];

    const equivalent = compareSpdxAlternativeBundleLoss({
      before,
      after: afterEquivalent,
      candidates,
    });
    expect(equivalent.status).toBe('compared');
    expect(equivalent.lostCandidates).toEqual([]);
    expect(equivalent.summary).toEqual({
      candidateCount: 3,
      evaluatedCount: 3,
      retainedCount: 2,
      lostCount: 0,
      unaffectedCount: 1,
      inconclusiveCount: 0,
    });

    // Regrouping that actually changes meaning: (MIT AND ISC) OR Apache-2.0
    const afterChanged = inventory([
      row('(MIT AND ISC) OR Apache-2.0', 'core', '1.0.0'),
      row('ISC OR BSD-3-Clause', 'util', '1.0.0'),
    ]);
    const changed = compareSpdxAlternativeBundleLoss({
      before,
      after: afterChanged,
      candidates,
    });
    expect(changed.lostCandidates).toEqual([]);

    // Candidate with only Apache-2.0 was NOT valid before, so it is unaffected.
    const onlyApache = compareSpdxAlternativeBundleLoss({
      before,
      after: afterChanged,
      candidates: [
        {
          id: 'apache-only',
          choices: [
            choice('core', '1.0.0', [atom('Apache-2.0')]),
            choice('util', '1.0.0', [atom('ISC')]),
          ],
        },
      ],
    });
    expect(onlyApache.lostCandidates).toEqual([]);
    expect(onlyApache.summary.unaffectedCount).toBe(1);

    // Opposite direction: (MIT AND ISC) OR Apache-2.0 -> MIT AND (ISC OR Apache-2.0) loses apache-only.
    const reversed = compareSpdxAlternativeBundleLoss({
      before: afterChanged,
      after: before,
      candidates: [
        {
          id: 'apache-only',
          choices: [
            choice('core', '1.0.0', [atom('Apache-2.0')]),
            choice('util', '1.0.0', [atom('ISC')]),
          ],
        },
      ],
    });
    expect(reversed.lostCandidates).toEqual([
      {
        id: 'apache-only',
        failingComponents: [{ name: 'core', version: '1.0.0' }],
      },
    ]);
  });

  it('keeps WITH exceptions strictly bound and rejects bare or mismatched exceptions', () => {
    const before = inventory([
      row('GPL-2.0-only WITH Classpath-exception-2.0', 'runtime', '1.0.0'),
    ]);
    const after = inventory([row('GPL-2.0-only WITH LLVM-exception', 'runtime', '1.0.0')]);
    const candidates: SpdxLicenseBundleCandidate[] = [
      {
        id: 'classpath',
        choices: [choice('runtime', '1.0.0', [atom('GPL-2.0-only', 'Classpath-exception-2.0')])],
      },
      {
        id: 'bare-gpl',
        choices: [choice('runtime', '1.0.0', [atom('GPL-2.0-only')])],
      },
      {
        id: 'llvm',
        choices: [choice('runtime', '1.0.0', [atom('GPL-2.0-only', 'LLVM-exception')])],
      },
    ];

    const result = compareSpdxAlternativeBundleLoss({ before, after, candidates });
    expect(result.status).toBe('compared');
    expect(result.lostCandidates).toEqual([
      {
        id: 'classpath',
        failingComponents: [{ name: 'runtime', version: '1.0.0' }],
      },
    ]);
    expect(result.summary).toEqual({
      candidateCount: 3,
      evaluatedCount: 3,
      retainedCount: 0,
      lostCount: 1,
      unaffectedCount: 2,
      inconclusiveCount: 0,
    });
  });

  it('sorts output deterministically regardless of input ordering and never mutates input', () => {
    const before = inventory([
      row('MIT OR ISC', 'beta', '1.0.0'),
      row('MIT OR ISC', 'alpha', '2.0.0'),
      row('ISC OR MIT', 'alpha', '2.0.0'),
    ]);
    const after = inventory([row('ISC', 'alpha', '2.0.0'), row('ISC', 'beta', '1.0.0')]);
    const candidates: SpdxLicenseBundleCandidate[] = [
      {
        id: 'z-mit',
        choices: [choice('beta', '1.0.0', [atom('MIT')]), choice('alpha', '2.0.0', [atom('MIT')])],
      },
      {
        id: 'a-mit',
        choices: [choice('beta', '1.0.0', [atom('MIT')]), choice('alpha', '2.0.0', [atom('MIT')])],
      },
    ];
    const input = { before, after, candidates };
    const snapshot = structuredClone(input);

    const first = compareSpdxAlternativeBundleLoss(input);
    expect(input).toEqual(snapshot);

    const second = compareSpdxAlternativeBundleLoss({
      before: inventory([...before.observations].reverse()),
      after: inventory([...after.observations].reverse()),
      candidates: [...candidates].reverse().map((c) => ({
        id: c.id,
        choices: [...c.choices].reverse(),
      })),
    });
    expect(second).toEqual(first);
    expect(first.lostCandidates.map((c) => c.id)).toEqual(['a-mit', 'z-mit']);
    expect(first.lostCandidates[0]?.failingComponents).toEqual([
      { name: 'alpha', version: '2.0.0' },
      { name: 'beta', version: '1.0.0' },
    ]);
  });

  it('reports inconclusive for unresolved references in expressions or candidates', () => {
    const before = inventory([
      row('MIT OR Unknown-License', 'alpha', '1.0.0'),
      row('MIT', 'beta', '1.0.0'),
    ]);
    const after = inventory([
      row('MIT', 'alpha', '1.0.0'),
      row('DocumentRef-ext:LicenseRef-custom', 'beta', '1.0.0'),
    ]);
    const candidates: SpdxLicenseBundleCandidate[] = [
      {
        id: 'with-unresolved-expr',
        choices: [choice('alpha', '1.0.0', [atom('MIT')]), choice('beta', '1.0.0', [atom('MIT')])],
      },
      {
        id: 'with-unknown-candidate-atom',
        choices: [
          choice('alpha', '1.0.0', [atom('MIT')]),
          choice('beta', '1.0.0', [atom('Unlisted-1.0', 'Unlisted-exc')]),
        ],
      },
    ];

    const result = compareSpdxAlternativeBundleLoss({ before, after, candidates });
    expect(result.status).toBe('inconclusive');
    expect(result.lostCandidates).toEqual([]);
    expect(result.inconclusiveCandidates.map((c) => c.id)).toEqual([
      'with-unknown-candidate-atom',
      'with-unresolved-expr',
    ]);
    expect(result.inconclusiveCandidates[1]?.diagnostics).toEqual([
      {
        code: 'component-inconclusive',
        side: 'after',
        name: 'beta',
        version: '1.0.0',
        reason: 'unsupported-expression',
      },
      {
        code: 'component-inconclusive',
        side: 'before',
        name: 'alpha',
        version: '1.0.0',
        reason: 'unknown-identifier',
      },
    ]);
    expect(result.inconclusiveCandidates[0]?.diagnostics).toEqual(
      expect.arrayContaining([
        {
          code: 'unknown-identifier',
          side: 'before',
          name: 'beta',
          version: '1.0.0',
          kind: 'unknown-license',
          identifier: 'Unlisted-1.0',
        },
        {
          code: 'unknown-identifier',
          side: 'before',
          name: 'beta',
          version: '1.0.0',
          kind: 'unknown-exception',
          identifier: 'Unlisted-exc',
        },
      ]),
    );
  });

  it('reports inconclusive for missing inventories, incomplete assignments, missing components, and ambiguous observations', () => {
    const valid = inventory([row('MIT', 'a', '1.0.0')]);
    const candidates: SpdxLicenseBundleCandidate[] = [
      { id: 'c1', choices: [choice('a', '1.0.0', [atom('MIT')])] },
    ];

    expect(compareSpdxAlternativeBundleLoss({ after: valid, candidates })).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      lostCandidates: [],
      diagnostics: [{ code: 'missing-inventory', side: 'before' }],
    });

    expect(
      compareSpdxAlternativeBundleLoss({ before: valid, after: null, candidates }),
    ).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      lostCandidates: [],
      diagnostics: [{ code: 'missing-inventory', side: 'after' }],
    });

    // Incomplete candidate assignment (misses component 'b')
    const twoComponent = inventory([row('MIT', 'a', '1.0.0'), row('ISC', 'b', '1.0.0')]);
    const incomplete = compareSpdxAlternativeBundleLoss({
      before: twoComponent,
      after: twoComponent,
      candidates: [{ id: 'partial', choices: [choice('a', '1.0.0', [atom('MIT')])] }],
    });
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.inconclusiveCandidates).toEqual([
      {
        id: 'partial',
        diagnostics: [
          { code: 'incomplete-assignment', side: 'after', name: 'b', version: '1.0.0' },
          { code: 'incomplete-assignment', side: 'before', name: 'b', version: '1.0.0' },
        ],
      },
    ]);

    // Missing component on after revision
    const missingComp = compareSpdxAlternativeBundleLoss({
      before: twoComponent,
      after: valid,
      candidates: [
        {
          id: 'full',
          choices: [choice('a', '1.0.0', [atom('MIT')]), choice('b', '1.0.0', [atom('ISC')])],
        },
      ],
    });
    expect(missingComp.status).toBe('inconclusive');
    expect(missingComp.inconclusiveCandidates[0]?.diagnostics).toEqual([
      { code: 'missing-component', side: 'after', name: 'b', version: '1.0.0' },
    ]);

    // Ambiguous observation within a single revision
    const ambiguous = compareSpdxAlternativeBundleLoss({
      before: inventory([row('MIT', 'a', '1.0.0'), row('ISC', 'a', '1.0.0')]),
      after: valid,
      candidates,
    });
    expect(ambiguous.status).toBe('inconclusive');
    expect(ambiguous.inconclusiveCandidates[0]?.diagnostics).toEqual([
      {
        code: 'component-inconclusive',
        side: 'before',
        name: 'a',
        version: '1.0.0',
        reason: 'ambiguous-observation',
      },
    ]);
  });

  it('respects weaker provenance ceilings and handles large component counts without combinatorial explosion', () => {
    const executed = inventory([row('MIT OR ISC', 'a', '1.0.0')], 'executed');
    const claimed = inventory([row('ISC', 'a', '1.0.0')], 'caller_claimed');
    const inferred = inventory([row('ISC', 'a', '1.0.0')], 'model_inferred');
    const candidates: SpdxLicenseBundleCandidate[] = [
      { id: 'mit', choices: [choice('a', '1.0.0', [atom('MIT')])] },
    ];

    expect(
      compareSpdxAlternativeBundleLoss({ before: claimed, after: executed, candidates })
        .evidenceLevel,
    ).toBe('model_inferred');
    expect(
      compareSpdxAlternativeBundleLoss({ before: executed, after: inferred, candidates })
        .evidenceLevel,
    ).toBe('model_inferred');

    const count = 80;
    const knownLicenses = Array.from({ length: count }, (_, i) => [`L${i}A`, `L${i}B`]).flat();
    const beforeRows = Array.from({ length: count }, (_, i) =>
      row(`L${i}A OR L${i}B`, `pkg-${String(i).padStart(3, '0')}`, '1.0.0'),
    );
    const afterRows = Array.from({ length: count }, (_, i) =>
      row(i === 42 ? `L${i}B` : `L${i}A OR L${i}B`, `pkg-${String(i).padStart(3, '0')}`, '1.0.0'),
    );
    const largeCandidate: SpdxLicenseBundleCandidate = {
      id: 'all-a',
      choices: Array.from({ length: count }, (_, i) =>
        choice(`pkg-${String(i).padStart(3, '0')}`, '1.0.0', [atom(`L${i}A`)]),
      ),
    };
    const large = compareSpdxAlternativeBundleLoss({
      before: inventory(beforeRows, 'executed', knownLicenses, []),
      after: inventory(afterRows, 'executed', knownLicenses, []),
      candidates: [largeCandidate],
    });
    expect(large.status).toBe('compared');
    expect(large.lostCandidates).toEqual([
      {
        id: 'all-a',
        failingComponents: [{ name: 'pkg-042', version: '1.0.0' }],
      },
    ]);
  });

  it('rejects malformed or unbounded inputs with explicit errors', () => {
    const valid = inventory([row('MIT', 'a', '1.0.0')]);
    expect(() =>
      compareSpdxAlternativeBundleLoss({
        before: valid,
        after: valid,
        candidates: [
          { id: 'dup', choices: [choice('a', '1.0.0', [atom('MIT')])] },
          { id: 'dup', choices: [choice('a', '1.0.0', [atom('MIT')])] },
        ],
      }),
    ).toThrow('duplicate candidate id');
    expect(() =>
      compareSpdxAlternativeBundleLoss({
        before: valid,
        after: valid,
        candidates: [{ id: 'bad\nid', choices: [choice('a', '1.0.0', [atom('MIT')])] }],
      }),
    ).toThrow('invalid candidate');
    expect(() =>
      compareSpdxAlternativeBundleLoss({
        before: valid,
        after: valid,
        candidates: Array.from({ length: 501 }, (_, i) => ({
          id: `c-${i}`,
          choices: [choice('a', '1.0.0', [atom('MIT')])],
        })),
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareSpdxAlternativeBundleLoss({
        before: valid,
        after: valid,
        candidates: [{ id: 'bad-lic', choices: [choice('a', '1.0.0', [atom('MIT+')])] }],
      }),
    ).toThrow('invalid license');
    expect(() =>
      compareSpdxAlternativeBundleLoss({
        before: valid,
        after: valid,
        candidates: [{ id: 'empty-choices', choices: [] }],
      }),
    ).toThrow('invalid candidate');
  });
});
