import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import type { ViewOutputColumn } from '../src/migration-view-output-delta.js';
import {
  compareMigrationViewOutputOrder,
  type MigrationViewOutputOrderInput,
} from '../src/migration-view-output-order.js';

const col = (name: string, ordinal: number, type = 'text'): ViewOutputColumn => ({
  name,
  ordinal,
  type,
});

const ref: MigrationSource = { path: 'migrations/002.sql', line: 15 };

const makeInput = (
  overrides?: Partial<MigrationViewOutputOrderInput>,
): MigrationViewOutputOrderInput => ({
  before: {
    complete: true,
    views: [
      {
        schema: 'public',
        view: 'active_users',
        complete: true,
        columns: [col('id', 1, 'bigint'), col('email', 2, 'text'), col('status', 3, 'text')],
      },
    ],
  },
  after: {
    complete: true,
    views: [
      {
        schema: 'public',
        view: 'active_users',
        complete: true,
        columns: [col('id', 1, 'bigint'), col('email', 2, 'text'), col('status', 3, 'text')],
      },
    ],
  },
  sources: [ref],
  ...overrides,
});

describe('migration view output order', () => {
  it('allows a safe appended column without reporting a shift', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('id', 1, 'bigint'),
              col('email', 2, 'text'),
              col('status', 3, 'text'),
              col('role', 4, 'text'),
            ],
          },
        ],
      },
    });
    const copy = structuredClone(input);

    const result = compareMigrationViewOutputOrder(input);

    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
    expect(input).toEqual(copy);
  });

  it('reports a leading insertion with earliest affected position and all displaced names', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('tenant_id', 1, 'uuid'),
              col('id', 2, 'bigint'),
              col('email', 3, 'text'),
              col('status', 4, 'text'),
            ],
          },
        ],
      },
    });

    const result = compareMigrationViewOutputOrder(input);

    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'shifted-outputs',
          view: { schema: 'public', view: 'active_users' },
          earliestPosition: 1,
          displacedColumns: ['id', 'email', 'status'],
          sources: [ref],
        },
      ],
    });
  });

  it('reports a middle insertion with only the displaced trailing names', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('id', 1, 'bigint'),
              col('tenant_id', 2, 'uuid'),
              col('email', 3, 'text'),
              col('status', 4, 'text'),
            ],
          },
        ],
      },
    });

    const result = compareMigrationViewOutputOrder(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'shifted-outputs',
        view: { schema: 'public', view: 'active_users' },
        earliestPosition: 2,
        displacedColumns: ['email', 'status'],
        sources: [ref],
      },
    ]);
  });

  it('reports an ordinal shift even when every column name and type is retained', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('id', 1, 'bigint'), col('email', 2, 'text')],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('id', 2, 'bigint'), col('email', 3, 'text')],
          },
        ],
      },
    });

    const result = compareMigrationViewOutputOrder(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'shifted-outputs',
        view: { schema: 'public', view: 'active_users' },
        earliestPosition: 1,
        displacedColumns: ['id', 'email'],
        sources: [ref],
      },
    ]);
  });

  it('leaves swapped same-typed columns to the existing reorder comparator', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('first_name', 1, 'text'), col('last_name', 2, 'text')],
          },
        ],
      },
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('last_name', 1, 'text'), col('first_name', 2, 'text')],
          },
        ],
      },
    });

    expect(compareMigrationViewOutputOrder(input).diagnostics).toEqual([]);
  });

  it('leaves pure removals and type changes to existing checks', () => {
    const removed = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('id', 1, 'bigint'), col('status', 2, 'text')],
          },
        ],
      },
    });
    expect(compareMigrationViewOutputOrder(removed).diagnostics).toEqual([]);

    const removedWithAppend = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('id', 1, 'bigint'), col('status', 2, 'text'), col('role', 3, 'text')],
          },
        ],
      },
    });
    expect(compareMigrationViewOutputOrder(removedWithAppend).diagnostics).toEqual([]);

    const typeChanged = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('id', 1, 'integer'), col('email', 2, 'text'), col('status', 3, 'text')],
          },
        ],
      },
    });
    expect(compareMigrationViewOutputOrder(typeChanged).diagnostics).toEqual([]);
  });

  it('reports forward displacement when an insertion shifts a column alongside a removal', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('tenant_id', 1, 'uuid'),
              col('id', 2, 'bigint'),
              col('status', 3, 'text'),
            ],
          },
        ],
      },
    });

    expect(compareMigrationViewOutputOrder(input).diagnostics).toEqual([
      {
        code: 'shifted-outputs',
        view: { schema: 'public', view: 'active_users' },
        earliestPosition: 1,
        displacedColumns: ['id'],
        sources: [ref],
      },
    ]);
  });

  it('keeps different schemas with the same view name separate and deterministic', () => {
    const otherRef: MigrationSource = { path: 'migrations/002.sql', line: 4 };
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'reporting',
            view: 'summary',
            complete: true,
            columns: [col('total', 2, 'numeric'), col('id', 1, 'bigint')],
          },
          {
            schema: 'analytics',
            view: 'summary',
            complete: true,
            columns: [col('id', 1, 'bigint'), col('score', 2, 'integer')],
          },
          {
            schema: 'analytics',
            view: 'dropped_view',
            complete: true,
            columns: [col('id', 1, 'bigint')],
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
            columns: [col('id', 1, 'bigint'), col('bucket', 2, 'text'), col('score', 3, 'integer')],
          },
          {
            schema: 'reporting',
            view: 'summary',
            complete: true,
            columns: [
              col('tenant_id', 1, 'uuid'),
              col('id', 2, 'bigint'),
              col('total', 3, 'numeric'),
            ],
          },
          {
            schema: 'reporting',
            view: 'added_view',
            complete: true,
            columns: [col('id', 1, 'bigint')],
          },
        ],
      },
      sources: [ref, otherRef],
    });

    const result = compareMigrationViewOutputOrder(input);
    const reversed = compareMigrationViewOutputOrder({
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
      sources: [otherRef, ref],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'shifted-outputs',
        view: { schema: 'analytics', view: 'summary' },
        earliestPosition: 2,
        displacedColumns: ['score'],
        sources: [otherRef, ref],
      },
      {
        code: 'shifted-outputs',
        view: { schema: 'reporting', view: 'summary' },
        earliestPosition: 1,
        displacedColumns: ['id', 'total'],
        sources: [otherRef, ref],
      },
    ]);
    expect(reversed).toEqual(result);
  });

  it('rejects repeated column names, duplicate ordinals and unresolved column names', () => {
    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({
          before: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [col('email', 1, 'text'), col('email', 2, 'text')],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate column');

    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [col('id', 1, 'bigint'), col('email', 1, 'text')],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate ordinal');

    for (const badName of ['', '   ', 'id\n', 'x'.repeat(257)]) {
      expect(() =>
        compareMigrationViewOutputOrder(
          makeInput({
            after: {
              complete: true,
              views: [
                {
                  schema: 'public',
                  view: 'active_users',
                  complete: true,
                  columns: [col(badName, 1, 'text')],
                },
              ],
            },
          }),
        ),
      ).toThrow('invalid column');
    }

    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [{ name: undefined as unknown as string, ordinal: 1, type: 'text' }],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid column');

    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({
          before: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [col('id', 0, 'bigint')],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid ordinal');
  });

  it('rejects incomplete inventories and incomplete projections', () => {
    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({ before: { ...makeInput().before, complete: false } }),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({ after: { ...makeInput().after, complete: false } }),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: false,
                columns: [col('id', 1, 'bigint')],
              },
            ],
          },
        }),
      ),
    ).toThrow('incomplete projection');
  });

  it('rejects malformed root inputs, duplicate views, malformed sources and oversized bounds', () => {
    expect(() =>
      compareMigrationViewOutputOrder(null as unknown as MigrationViewOutputOrderInput),
    ).toThrow('invalid input');

    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({
          before: {
            complete: true,
            views: [makeInput().before.views[0]!, makeInput().before.views[0]!],
          },
        }),
      ),
    ).toThrow('duplicate view');

    expect(() => compareMigrationViewOutputOrder(makeInput({ sources: [] }))).toThrow(
      'invalid input',
    );
    expect(() =>
      compareMigrationViewOutputOrder(makeInput({ sources: new Array<MigrationSource>(1) })),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationViewOutputOrder(makeInput({ sources: [{ path: '../secret.sql', line: 1 }] })),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationViewOutputOrder(makeInput({ sources: [ref, { ...ref }] })),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({
          before: {
            complete: true,
            views: Array.from({ length: 1001 }, (_, index) => ({
              schema: 'public',
              view: `view_${index}`,
              complete: true,
              columns: [],
            })),
          },
        }),
      ),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationViewOutputOrder(
        makeInput({
          before: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'wide_view',
                complete: true,
                columns: Array.from({ length: 1001 }, (_, index) => col(`c${index}`, index + 1)),
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid projection');
  });
});
