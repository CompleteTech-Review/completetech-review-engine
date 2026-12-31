import { describe, expect, it } from 'vitest';
import {
  compareMigrationExclusionConstraints,
  type ExclusionConstraintDefinition,
  type MigrationExclusionConstraintsInput,
} from '../src/migration-exclusion-constraints.js';

const source = { path: 'migrations/014_exclusions.sql', line: 8 };
const constraint = (
  schema: string,
  table: string,
  name: string,
  expressionIdentity = 'during:v1',
  operatorIdentity = 'pg_catalog.&&',
  predicateIdentity = 'true:v1',
): ExclusionConstraintDefinition => ({
  schema,
  table,
  name,
  elements: [{ expressionIdentity, operatorIdentity }],
  predicateIdentity,
});
const inv = (constraints: readonly ExclusionConstraintDefinition[], complete = true) => ({
  complete,
  constraints,
});
const base = (
  overrides: Partial<MigrationExclusionConstraintsInput> = {},
): MigrationExclusionConstraintsInput => ({
  before: inv([constraint('booking', 'reservations', 'reservations_no_overlap')]),
  after: inv([constraint('booking', 'reservations', 'reservations_no_overlap')]),
  sources: [source],
  ...overrides,
});

describe('migration exclusion constraint comparison', () => {
  it('detects ordered expression/operator changes including PostgreSQL range overlap', () => {
    const result = compareMigrationExclusionConstraints(
      base({
        after: inv([
          constraint(
            'booking',
            'reservations',
            'reservations_no_overlap',
            'during:v1',
            'pg_catalog.=',
          ),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'exclusion-constraint-changed',
        schema: 'booking',
        table: 'reservations',
        name: 'reservations_no_overlap',
        changed: ['elements'],
        sources: [source],
      },
    ]);
  });

  it('detects effective predicate changes without asserting enforcement became weaker', () => {
    expect(
      compareMigrationExclusionConstraints(
        base({
          after: inv([
            constraint(
              'booking',
              'reservations',
              'reservations_no_overlap',
              'during:v1',
              'pg_catalog.&&',
              'cancelled_at IS NULL:v2',
            ),
          ]),
        }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'exclusion-constraint-changed',
        schema: 'booking',
        table: 'reservations',
        name: 'reservations_no_overlap',
        changed: ['predicate'],
        sources: [source],
      },
    ]);
  });

  it('matches identities across reordered inventories and distinguishes schemas', () => {
    const result = compareMigrationExclusionConstraints(
      base({
        before: inv([
          constraint('one', 'reservations', 'same'),
          constraint('two', 'reservations', 'same'),
        ]),
        after: inv([
          constraint('two', 'reservations', 'same', 'during:v2'),
          constraint('one', 'reservations', 'same'),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'exclusion-constraint-changed',
        schema: 'two',
        table: 'reservations',
        name: 'same',
        changed: ['elements'],
        sources: [source],
      },
    ]);
  });

  it('reports removed constraints by full identity', () => {
    expect(
      compareMigrationExclusionConstraints(
        base({
          before: inv([constraint('booking', 'reservations', 'gone')]),
          after: inv([]),
        }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'exclusion-constraint-removed',
        schema: 'booking',
        table: 'reservations',
        name: 'gone',
        sources: [source],
      },
    ]);
  });

  it('reports unknown predicates and duplicate identities as inconclusive', () => {
    const result = compareMigrationExclusionConstraints(
      base({
        before: inv([
          {
            schema: 'booking',
            table: 'reservations',
            name: 'unknown',
            elements: [{ expressionIdentity: 'during:v1', operatorIdentity: 'pg_catalog.&&' }],
          },
          constraint('booking', 'reservations', 'duplicate'),
          constraint('booking', 'reservations', 'duplicate', 'other'),
        ]),
        after: inv([
          constraint('booking', 'reservations', 'unknown'),
          constraint('booking', 'reservations', 'duplicate'),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'exclusion-constraint-inconclusive',
        side: 'before',
        reason: 'ambiguous-identity',
        schema: 'booking',
        table: 'reservations',
        name: 'duplicate',
        sources: [source],
      },
      {
        code: 'exclusion-constraint-inconclusive',
        side: 'before',
        reason: 'unknown-predicate',
        schema: 'booking',
        table: 'reservations',
        name: 'unknown',
        sources: [source],
      },
    ]);
  });

  it('treats absent and blank predicate identities as unknown', () => {
    for (const predicateIdentity of [undefined, '', '   ']) {
      const item = constraint('booking', 'reservations', 'unknown-predicate');
      const withoutPredicate = { ...item } as ExclusionConstraintDefinition & {
        predicateIdentity?: string;
      };
      if (predicateIdentity === undefined) delete withoutPredicate.predicateIdentity;
      else withoutPredicate.predicateIdentity = predicateIdentity;
      expect(
        compareMigrationExclusionConstraints(
          base({ before: inv([withoutPredicate]), after: inv([]) }),
        ).diagnostics,
      ).toEqual([
        {
          code: 'exclusion-constraint-inconclusive',
          side: 'before',
          reason: 'unknown-predicate',
          schema: 'booking',
          table: 'reservations',
          name: 'unknown-predicate',
          sources: [source],
        },
      ]);
    }
  });

  it('keeps malformed predicate identities under missing metadata', () => {
    for (const predicateIdentity of [null, 'x'.repeat(1025), '\u0001']) {
      const item = {
        ...constraint('booking', 'reservations', 'invalid-predicate'),
        predicateIdentity,
      } as unknown as ExclusionConstraintDefinition;
      expect(
        compareMigrationExclusionConstraints(base({ before: inv([item]), after: inv([]) }))
          .diagnostics,
      ).toEqual([
        {
          code: 'exclusion-constraint-inconclusive',
          side: 'before',
          reason: 'missing-metadata',
          schema: 'booking',
          table: 'reservations',
          name: 'invalid-predicate',
          sources: [source],
        },
      ]);
    }
  });

  it('suppresses definite results an unresolved after identity could match', () => {
    const unresolved: ExclusionConstraintDefinition = {
      schema: 'booking',
      table: 'reservations',
      elements: [{ expressionIdentity: 'during:v1', operatorIdentity: 'pg_catalog.&&' }],
      predicateIdentity: 'true:v1',
    };
    expect(
      compareMigrationExclusionConstraints(
        base({
          before: inv([
            constraint('booking', 'reservations', 'maybe-removed'),
            constraint('booking', 'reservations', 'maybe-changed'),
          ]),
          after: inv([
            unresolved,
            constraint('booking', 'reservations', 'maybe-changed', 'during:v2'),
          ]),
        }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'exclusion-constraint-inconclusive',
        side: 'after',
        reason: 'missing-metadata',
        schema: 'booking',
        table: 'reservations',
        sources: [source],
      },
    ]);
  });

  it('uses deterministic static_tool provenance and suppresses comparisons for incomplete inventories', () => {
    const input = base({ before: inv([], false) });
    expect(compareMigrationExclusionConstraints(input)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        { code: 'exclusion-constraint-inventory-incomplete', side: 'before', sources: [source] },
      ],
    });
  });
});
