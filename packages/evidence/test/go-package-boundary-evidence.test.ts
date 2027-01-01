import { describe, expect, it } from 'vitest';
import { type GoImportRevision } from '../src/go-import-graph.js';
import {
  compareGoPackageBoundaries,
  type GoPackageBoundaryRule,
} from '../src/go-package-boundary-evidence.js';
import { IMPORT_BOUNDARY_DELTA_VERSION } from '../src/import-boundary-delta.js';

const revision = (
  packages: GoImportRevision['inventory']['packages'],
  inScope: string[],
  externalDependencies: string[] = [],
  complete = true,
): GoImportRevision => ({
  inventory: { complete, packages },
  inScope,
  externalDependencies,
});

const INCONCLUSIVE = {
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
  evidenceCeiling: 'static_tool',
} as const;

describe('Go package boundary evidence', () => {
  it('reports a newly introduced boundary violation that does not form a cycle', () => {
    const rules: GoPackageBoundaryRule[] = [
      {
        rule: 'domain-no-infra',
        sources: ['example.com/app/internal/domain'],
        targets: ['example.com/app/internal/infra'],
      },
    ];
    const result = compareGoPackageBoundaries({
      base: revision(
        [
          { importPath: 'example.com/app/internal/domain', imports: [] },
          { importPath: 'example.com/app/internal/infra', imports: [] },
        ],
        ['example.com/app/internal/domain', 'example.com/app/internal/infra'],
      ),
      head: revision(
        [
          {
            importPath: 'example.com/app/internal/domain',
            imports: ['example.com/app/internal/infra'],
          },
          { importPath: 'example.com/app/internal/infra', imports: [] },
        ],
        ['example.com/app/internal/domain', 'example.com/app/internal/infra'],
      ),
      rules,
    });

    expect(result).toEqual({
      status: 'complete',
      validatorVersion: IMPORT_BOUNDARY_DELTA_VERSION,
      evidenceCeiling: 'static_tool',
      violations: [
        {
          status: 'new',
          rule: 'domain-no-infra',
          source: 'example.com/app/internal/domain',
          target: 'example.com/app/internal/infra',
        },
      ],
    });
  });

  it('distinguishes persistent violations and omits repaired dependencies', () => {
    const rules: GoPackageBoundaryRule[] = [
      {
        rule: 'no-infra-from-core',
        sources: ['example.com/app/core/billing', 'example.com/app/core/orders'],
        targets: ['example.com/app/infra/db'],
      },
    ];
    const result = compareGoPackageBoundaries({
      base: revision(
        [
          { importPath: 'example.com/app/core/billing', imports: ['example.com/app/infra/db'] },
          { importPath: 'example.com/app/core/orders', imports: ['example.com/app/infra/db'] },
          { importPath: 'example.com/app/infra/db', imports: [] },
        ],
        ['example.com/app/core/billing', 'example.com/app/core/orders', 'example.com/app/infra/db'],
      ),
      head: revision(
        [
          { importPath: 'example.com/app/core/billing', imports: ['example.com/app/infra/db'] },
          { importPath: 'example.com/app/core/orders', imports: [] },
          { importPath: 'example.com/app/infra/db', imports: [] },
        ],
        ['example.com/app/core/billing', 'example.com/app/core/orders', 'example.com/app/infra/db'],
      ),
      rules,
    });

    expect(result).toEqual({
      status: 'complete',
      validatorVersion: IMPORT_BOUNDARY_DELTA_VERSION,
      evidenceCeiling: 'static_tool',
      violations: [
        {
          status: 'persistent',
          rule: 'no-infra-from-core',
          source: 'example.com/app/core/billing',
          target: 'example.com/app/infra/db',
        },
      ],
    });
  });

  it('matches exact package identities when different packages share short names', () => {
    const rules: GoPackageBoundaryRule[] = [
      {
        rule: 'internal-auth-no-internal-db',
        sources: ['example.com/app/internal/auth'],
        targets: ['example.com/app/internal/db'],
      },
    ];
    const rev = revision(
      [
        {
          importPath: 'example.com/app/pkg/auth',
          imports: ['example.com/app/pkg/db', 'example.com/app/internal/db'],
        },
        {
          importPath: 'example.com/app/internal/auth',
          imports: ['example.com/app/pkg/db'],
        },
        { importPath: 'example.com/app/pkg/db', imports: [] },
        { importPath: 'example.com/app/internal/db', imports: [] },
      ],
      [
        'example.com/app/pkg/auth',
        'example.com/app/internal/auth',
        'example.com/app/pkg/db',
        'example.com/app/internal/db',
      ],
    );

    const result = compareGoPackageBoundaries({ base: rev, head: rev, rules });
    expect(result).toEqual({
      status: 'complete',
      validatorVersion: IMPORT_BOUNDARY_DELTA_VERSION,
      evidenceCeiling: 'static_tool',
      violations: [],
    });
  });

  it('is stable under reordered packages, imports, scopes, rules, and duplicate edges', () => {
    const rules: GoPackageBoundaryRule[] = [
      {
        rule: 'z-rule',
        sources: ['example.com/app/b', 'example.com/app/a'],
        targets: ['example.com/app/d', 'example.com/app/c'],
      },
      {
        rule: 'a-rule',
        sources: ['example.com/app/a'],
        targets: ['example.com/app/c'],
      },
    ];
    const base = revision(
      [
        { importPath: 'example.com/app/a', imports: ['example.com/app/c'] },
        { importPath: 'example.com/app/b', imports: [] },
        { importPath: 'example.com/app/c', imports: [] },
        { importPath: 'example.com/app/d', imports: [] },
      ],
      ['example.com/app/a', 'example.com/app/b', 'example.com/app/c', 'example.com/app/d'],
    );
    const head = revision(
      [
        {
          importPath: 'example.com/app/a',
          imports: ['example.com/app/d', 'example.com/app/c', 'example.com/app/c'],
        },
        { importPath: 'example.com/app/b', imports: ['example.com/app/c'] },
        { importPath: 'example.com/app/c', imports: [] },
        { importPath: 'example.com/app/d', imports: [] },
      ],
      ['example.com/app/a', 'example.com/app/b', 'example.com/app/c', 'example.com/app/d'],
    );
    const shuffledHead = revision(
      [...head.inventory.packages].reverse().map((pkg) => ({
        ...pkg,
        imports: [...pkg.imports].reverse(),
      })),
      [...head.inScope].reverse(),
    );
    const shuffledRules = [...rules].reverse().map((entry) => ({
      ...entry,
      sources: [...entry.sources].reverse(),
      targets: [...entry.targets].reverse(),
    }));

    const first = compareGoPackageBoundaries({ base, head, rules });
    const second = compareGoPackageBoundaries({ base, head: shuffledHead, rules: shuffledRules });

    expect(first).toEqual(second);
    expect(first).toEqual({
      status: 'complete',
      validatorVersion: IMPORT_BOUNDARY_DELTA_VERSION,
      evidenceCeiling: 'static_tool',
      violations: [
        {
          status: 'persistent',
          rule: 'a-rule',
          source: 'example.com/app/a',
          target: 'example.com/app/c',
        },
        {
          status: 'persistent',
          rule: 'z-rule',
          source: 'example.com/app/a',
          target: 'example.com/app/c',
        },
        {
          status: 'new',
          rule: 'z-rule',
          source: 'example.com/app/a',
          target: 'example.com/app/d',
        },
        {
          status: 'new',
          rule: 'z-rule',
          source: 'example.com/app/b',
          target: 'example.com/app/c',
        },
      ],
    });
  });

  it('keeps external dependencies separate from internal boundary checks', () => {
    const rev = revision(
      [
        {
          importPath: 'example.com/app/domain',
          imports: ['github.com/ext/http', 'example.com/app/shared'],
        },
        { importPath: 'example.com/app/shared', imports: [] },
        { importPath: 'example.com/outside', imports: ['example.com/app/domain'] },
      ],
      ['example.com/app/domain', 'example.com/app/shared'],
      ['github.com/ext/http'],
    );
    const rules: GoPackageBoundaryRule[] = [
      {
        rule: 'external-ignored-in-internal-graph',
        sources: ['example.com/app/domain'],
        targets: ['github.com/ext/http'],
      },
      {
        rule: 'outside-not-in-scope',
        sources: ['example.com/outside'],
        targets: ['example.com/app/domain'],
      },
    ];

    expect(compareGoPackageBoundaries({ base: rev, head: rev, rules })).toEqual({
      status: 'complete',
      validatorVersion: IMPORT_BOUNDARY_DELTA_VERSION,
      evidenceCeiling: 'static_tool',
      violations: [],
    });
  });

  it('allows an empty rules list and reports no violations', () => {
    const rev = revision(
      [
        { importPath: 'example.com/app/a', imports: ['example.com/app/b'] },
        { importPath: 'example.com/app/b', imports: [] },
      ],
      ['example.com/app/a', 'example.com/app/b'],
    );
    expect(compareGoPackageBoundaries({ base: rev, head: rev, rules: [] })).toEqual({
      status: 'complete',
      validatorVersion: IMPORT_BOUNDARY_DELTA_VERSION,
      evidenceCeiling: 'static_tool',
      violations: [],
    });
  });

  it('returns inconclusive for incomplete inventory, missing scope, unresolved imports, and listing errors', () => {
    const valid = revision(
      [{ importPath: 'example.com/app/a', imports: [] }],
      ['example.com/app/a'],
    );
    const rules: GoPackageBoundaryRule[] = [
      {
        rule: 'r1',
        sources: ['example.com/app/a'],
        targets: ['example.com/app/b'],
      },
    ];

    for (const candidate of [
      revision(
        [{ importPath: 'example.com/app/a', imports: [] }],
        ['example.com/app/a'],
        [],
        false,
      ),
      revision([], ['example.com/app/a']),
      revision(
        [{ importPath: 'example.com/app/a', imports: ['example.com/app/missing'] }],
        ['example.com/app/a'],
      ),
      revision(
        [{ importPath: 'example.com/app/a', imports: [], error: 'load failed' }],
        ['example.com/app/a'],
      ),
      revision(
        [{ importPath: 'example.com/app/a', imports: [] }],
        ['example.com/app/a'],
        ['example.com/app/a'],
      ),
    ]) {
      expect(compareGoPackageBoundaries({ base: valid, head: candidate, rules })).toEqual(
        INCONCLUSIVE,
      );
    }
  });

  it('returns inconclusive for duplicate identities or invalid rules', () => {
    const valid = revision(
      [{ importPath: 'example.com/app/a', imports: [] }],
      ['example.com/app/a'],
    );
    const duplicatePkg = revision(
      [
        { importPath: 'example.com/app/a', imports: [] },
        { importPath: 'example.com/app/a', imports: [] },
      ],
      ['example.com/app/a'],
    );
    expect(compareGoPackageBoundaries({ base: valid, head: duplicatePkg, rules: [] })).toEqual(
      INCONCLUSIVE,
    );

    const badRules: GoPackageBoundaryRule[][] = [
      [{ rule: '', sources: ['example.com/app/a'], targets: ['example.com/app/b'] }],
      [{ rule: 'bad rule', sources: ['example.com/app/a'], targets: ['example.com/app/b'] }],
      [{ rule: 'empty-src', sources: [], targets: ['example.com/app/b'] }],
      [{ rule: 'empty-dst', sources: ['example.com/app/a'], targets: [] }],
      [
        {
          rule: 'dup-src',
          sources: ['example.com/app/a', 'example.com/app/a'],
          targets: ['example.com/app/b'],
        },
      ],
      [{ rule: 'bad-path', sources: ['example.com/../a'], targets: ['example.com/app/b'] }],
      [
        { rule: 'dup-rule', sources: ['example.com/app/a'], targets: ['example.com/app/b'] },
        { rule: 'dup-rule', sources: ['example.com/app/c'], targets: ['example.com/app/d'] },
      ],
    ];

    for (const rules of badRules) {
      expect(compareGoPackageBoundaries({ base: valid, head: valid, rules })).toEqual(INCONCLUSIVE);
    }
  });

  it('does not infer rules from directory names or mutate caller input', () => {
    const base = revision(
      [
        { importPath: 'example.com/app/domain', imports: [] },
        { importPath: 'example.com/app/infra', imports: [] },
      ],
      ['example.com/app/domain', 'example.com/app/infra'],
    );
    const head = revision(
      [
        { importPath: 'example.com/app/domain', imports: ['example.com/app/infra'] },
        { importPath: 'example.com/app/infra', imports: [] },
      ],
      ['example.com/app/domain', 'example.com/app/infra'],
    );
    const snapshot = structuredClone({ base, head });

    const result = compareGoPackageBoundaries({ base, head, rules: [] });
    expect(result).toEqual({
      status: 'complete',
      validatorVersion: IMPORT_BOUNDARY_DELTA_VERSION,
      evidenceCeiling: 'static_tool',
      violations: [],
    });
    expect({ base, head }).toEqual(snapshot);
  });
});
