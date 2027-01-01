import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import type { CanonicalTypeIdentity } from '../src/migration-view-column-types.js';
import {
  compareMigrationViewOutputWidth,
  type MigrationViewOutputWidthInput,
  type ViewOutputCharacterWidth,
  type ViewOutputWidthEntry,
} from '../src/migration-view-output-width.js';

const beforeSource: MigrationSource = { path: 'migrations/001_before.sql', line: 12 };
const afterSource: MigrationSource = { path: 'migrations/002_after.sql', line: 28 };

const typeId = (schema: string, name: string): CanonicalTypeIdentity => ({ schema, name });
const varcharType = typeId('pg_catalog', 'varchar');
const bounded = (maxChars: number): ViewOutputCharacterWidth => ({ kind: 'bounded', maxChars });
const unlimited: ViewOutputCharacterWidth = { kind: 'unlimited' };
const unknown: ViewOutputCharacterWidth = { kind: 'unknown' };

const col = (
  name: string,
  ordinal: number,
  resolvedType: CanonicalTypeIdentity | null,
  effectiveWidth: ViewOutputCharacterWidth,
  displayType?: string,
): ViewOutputWidthEntry =>
  displayType === undefined
    ? { name, ordinal, resolvedType, effectiveWidth }
    : { name, ordinal, resolvedType, effectiveWidth, displayType };

const makeInput = (
  overrides?: Partial<MigrationViewOutputWidthInput>,
): MigrationViewOutputWidthInput => ({
  before: {
    complete: true,
    views: [
      {
        schema: 'public',
        view: 'customer_contacts',
        complete: true,
        source: beforeSource,
        columns: [
          col('id', 1, typeId('pg_catalog', 'int8'), unknown, 'bigint'),
          col('email', 2, varcharType, bounded(120), 'character varying(120)'),
        ],
      },
    ],
  },
  after: {
    complete: true,
    views: [
      {
        schema: 'public',
        view: 'customer_contacts',
        complete: true,
        source: afterSource,
        columns: [
          col('id', 1, typeId('pg_catalog', 'int8'), unknown, 'bigint'),
          col('email', 2, varcharType, bounded(120), 'character varying(120)'),
        ],
      },
    ],
  },
  ...overrides,
});

describe('migration view output width', () => {
  it('detects a narrower bounded varchar width on a retained output preserving its alias name', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: beforeSource,
            columns: [
              col('contact_code', 1, varcharType, bounded(64), 'character varying(64)'),
              col('notes', 2, varcharType, bounded(100), 'varchar(100)'),
            ],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: afterSource,
            columns: [
              col('contact_code', 1, varcharType, bounded(32), 'varchar(32)'),
              col('notes', 2, varcharType, bounded(255), 'character varying(255)'),
            ],
          },
        ],
      },
    });
    const copy = structuredClone(input);

    const result = compareMigrationViewOutputWidth(input);

    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'view-output-width-narrowed',
          view: { schema: 'public', view: 'customer_contacts' },
          column: 'contact_code',
          ordinal: 1,
          baseType: { schema: 'pg_catalog', name: 'varchar' },
          previousWidth: { kind: 'bounded', maxChars: 64 },
          nextWidth: { kind: 'bounded', maxChars: 32 },
          previousSource: beforeSource,
          nextSource: afterSource,
        },
      ],
    });
    expect(input).toEqual(copy);
  });

  it('detects a transition from explicitly unlimited varchar to bounded', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: beforeSource,
            columns: [col('email', 1, varcharType, unlimited, 'character varying')],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: afterSource,
            columns: [col('email', 1, varcharType, bounded(80), 'varchar(80)')],
          },
        ],
      },
    });

    const result = compareMigrationViewOutputWidth(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'view-output-width-narrowed',
        view: { schema: 'public', view: 'customer_contacts' },
        column: 'email',
        ordinal: 1,
        baseType: { schema: 'pg_catalog', name: 'varchar' },
        previousWidth: { kind: 'unlimited' },
        nextWidth: { kind: 'bounded', maxChars: 80 },
        previousSource: beforeSource,
        nextSource: afterSource,
      },
    ]);
  });

  it('ignores equal limits, widenings, and bounded-to-unlimited transitions', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: beforeSource,
            columns: [
              col('same_bound', 1, varcharType, bounded(50)),
              col('widened', 2, varcharType, bounded(50)),
              col('unbounded', 3, varcharType, bounded(50)),
              col('still_unlimited', 4, varcharType, unlimited),
            ],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: afterSource,
            columns: [
              col('same_bound', 1, varcharType, bounded(50)),
              col('widened', 2, varcharType, bounded(100)),
              col('unbounded', 3, varcharType, unlimited),
              col('still_unlimited', 4, varcharType, unlimited),
            ],
          },
        ],
      },
    });

    expect(compareMigrationViewOutputWidth(input).diagnostics).toEqual([]);
  });

  it('excludes removed columns, added columns, dropped views, and added views', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: beforeSource,
            columns: [
              col('email', 1, varcharType, bounded(120)),
              col('removed_note', 2, varcharType, bounded(500)),
            ],
          },
          {
            schema: 'public',
            view: 'dropped_view',
            complete: true,
            source: beforeSource,
            columns: [col('email', 1, varcharType, bounded(120))],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: afterSource,
            columns: [
              col('email', 1, varcharType, bounded(120)),
              col('added_note', 2, varcharType, bounded(20)),
            ],
          },
          {
            schema: 'public',
            view: 'added_view',
            complete: true,
            source: afterSource,
            columns: [col('email', 1, varcharType, bounded(20))],
          },
        ],
      },
    });

    expect(compareMigrationViewOutputWidth(input).diagnostics).toEqual([]);
  });

  it('distinguishes same-named views in distinct schemas and sorts diagnostics deterministically', () => {
    const reportingBefore: MigrationSource = { path: 'migrations/010_reporting.sql', line: 5 };
    const reportingAfter: MigrationSource = { path: 'migrations/011_reporting.sql', line: 9 };
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'reporting',
            view: 'summary',
            complete: true,
            source: reportingBefore,
            columns: [
              col('label', 2, varcharType, bounded(100)),
              col('code', 1, varcharType, bounded(40)),
            ],
          },
          {
            schema: 'analytics',
            view: 'summary',
            complete: true,
            source: beforeSource,
            columns: [
              col('label', 2, varcharType, bounded(80)),
              col('code', 1, varcharType, unlimited),
            ],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'analytics',
            view: 'summary',
            complete: true,
            source: afterSource,
            columns: [
              col('code', 1, varcharType, bounded(16)),
              col('label', 2, varcharType, bounded(80)),
            ],
          },
          {
            schema: 'reporting',
            view: 'summary',
            complete: true,
            source: reportingAfter,
            columns: [
              col('label', 2, varcharType, bounded(50)),
              col('code', 1, varcharType, bounded(40)),
            ],
          },
        ],
      },
    });

    const reversed: MigrationViewOutputWidthInput = {
      before: {
        complete: true,
        views: [...input.before.views]
          .reverse()
          .map((view) => ({ ...view, columns: [...view.columns].reverse() })),
      },
      after: {
        complete: true,
        views: [...input.after.views]
          .reverse()
          .map((view) => ({ ...view, columns: [...view.columns].reverse() })),
      },
    };

    const result = compareMigrationViewOutputWidth(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'view-output-width-narrowed',
        view: { schema: 'analytics', view: 'summary' },
        column: 'code',
        ordinal: 1,
        baseType: { schema: 'pg_catalog', name: 'varchar' },
        previousWidth: { kind: 'unlimited' },
        nextWidth: { kind: 'bounded', maxChars: 16 },
        previousSource: beforeSource,
        nextSource: afterSource,
      },
      {
        code: 'view-output-width-narrowed',
        view: { schema: 'reporting', view: 'summary' },
        column: 'label',
        ordinal: 2,
        baseType: { schema: 'pg_catalog', name: 'varchar' },
        previousWidth: { kind: 'bounded', maxChars: 100 },
        nextWidth: { kind: 'bounded', maxChars: 50 },
        previousSource: reportingBefore,
        nextSource: reportingAfter,
      },
    ]);
    expect(compareMigrationViewOutputWidth(reversed)).toEqual(result);
  });

  it('skips unknown widths, unknown base types, changed base types, non-varchar types, and shifted ordinals', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: beforeSource,
            columns: [
              col('unknown_before', 1, varcharType, unknown),
              col('unknown_after', 2, varcharType, bounded(100)),
              col('unknown_type', 3, null, bounded(100)),
              col('changed_type', 4, varcharType, bounded(100)),
              col('other_type', 5, typeId('pg_catalog', 'text'), bounded(100)),
              col('shifted', 6, varcharType, bounded(100)),
            ],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'customer_contacts',
            complete: true,
            source: afterSource,
            columns: [
              col('unknown_before', 1, varcharType, bounded(20)),
              col('unknown_after', 2, varcharType, unknown),
              col('unknown_type', 3, varcharType, bounded(20)),
              col('changed_type', 4, typeId('pg_catalog', 'text'), bounded(20)),
              col('other_type', 5, typeId('pg_catalog', 'text'), bounded(20)),
              col('inserted', 6, varcharType, bounded(10)),
              col('shifted', 7, varcharType, bounded(20)),
            ],
          },
        ],
      },
    });

    expect(compareMigrationViewOutputWidth(input).diagnostics).toEqual([]);
  });

  it('rejects invalid nonpositive, non-integer, and malformed width bounds', () => {
    for (const badMaxChars of [0, -1, -100, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        compareMigrationViewOutputWidth(
          makeInput({
            after: {
              complete: true,
              views: [
                {
                  schema: 'public',
                  view: 'customer_contacts',
                  complete: true,
                  source: afterSource,
                  columns: [col('email', 1, varcharType, bounded(badMaxChars))],
                },
              ],
            },
          }),
        ),
      ).toThrow('invalid width bound');
    }

    expect(() =>
      compareMigrationViewOutputWidth(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'customer_contacts',
                complete: true,
                source: afterSource,
                columns: [
                  col('email', 1, varcharType, {
                    kind: 'invalid',
                  } as unknown as ViewOutputCharacterWidth),
                ],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid width');
  });

  it('rejects ambiguous identities, incomplete inventories or projections, bad sources, and oversized inputs', () => {
    expect(() =>
      compareMigrationViewOutputWidth(
        makeInput({
          before: {
            complete: true,
            views: [makeInput().before.views[0]!, makeInput().before.views[0]!],
          },
        }),
      ),
    ).toThrow('duplicate view');

    expect(() =>
      compareMigrationViewOutputWidth(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'customer_contacts',
                complete: true,
                source: afterSource,
                columns: [
                  col('email', 1, varcharType, bounded(10)),
                  col('email', 2, varcharType, bounded(20)),
                ],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate column');

    expect(() =>
      compareMigrationViewOutputWidth(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'customer_contacts',
                complete: true,
                source: afterSource,
                columns: [
                  col('email', 1, varcharType, bounded(10)),
                  col('phone', 1, varcharType, bounded(20)),
                ],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate ordinal');

    expect(() =>
      compareMigrationViewOutputWidth(
        makeInput({
          before: { ...makeInput().before, complete: false },
        }),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewOutputWidth(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'customer_contacts',
                complete: false,
                source: afterSource,
                columns: [],
              },
            ],
          },
        }),
      ),
    ).toThrow('incomplete projection');

    expect(() =>
      compareMigrationViewOutputWidth(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'customer_contacts',
                complete: true,
                source: { path: '../secret.sql', line: 1 },
                columns: [col('email', 1, varcharType, bounded(10))],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationViewOutputWidth(
        makeInput({
          before: {
            complete: true,
            views: Array.from({ length: 1001 }, (_, index) => ({
              schema: 'public',
              view: `view_${index}`,
              complete: true,
              source: beforeSource,
              columns: [],
            })),
          },
        }),
      ),
    ).toThrow('invalid inventory');

    expect(() =>
      compareMigrationViewOutputWidth(
        makeInput({
          before: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'wide_view',
                complete: true,
                source: beforeSource,
                columns: Array.from({ length: 1001 }, (_, index) =>
                  col(`c${index}`, index + 1, varcharType, bounded(10)),
                ),
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid projection');
  });
});
