import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import {
  compareMigrationViewColumnRenames,
  type IdentifiedViewOutputColumn,
  type MigrationViewColumnRenameInput,
  type ViewOutputCorrespondence,
} from '../src/migration-view-column-rename.js';

const col = (
  outputId: string,
  name: string,
  ordinal: number,
  type = 'text',
): IdentifiedViewOutputColumn => ({
  outputId,
  name,
  ordinal,
  type,
});

const mapCol = (
  beforeOutputId: string,
  afterOutputId: string,
  schema = 'public',
  view = 'active_users',
): ViewOutputCorrespondence => ({
  view: { schema, view },
  beforeOutputId,
  afterOutputId,
});

const ref: MigrationSource = { path: 'migrations/001.sql', line: 12 };

const makeInput = (
  overrides?: Partial<MigrationViewColumnRenameInput>,
): MigrationViewColumnRenameInput => ({
  before: {
    complete: true,
    views: [
      {
        schema: 'public',
        view: 'active_users',
        complete: true,
        columns: [col('out_id', 'id', 1, 'bigint'), col('out_email', 'email', 2, 'text')],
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
        columns: [col('out_id', 'id', 1, 'bigint'), col('out_email', 'email', 2, 'text')],
      },
    ],
  },
  correspondence: [mapCol('out_id', 'out_id'), mapCol('out_email', 'out_email')],
  sources: [ref],
  ...overrides,
});

describe('migration view column rename', () => {
  it('reports a rename even when type and ordinal remain unchanged', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('out_id', 'id', 1, 'bigint'),
              col('out_email', 'contact_email', 2, 'text'),
            ],
          },
        ],
      },
    });
    const copy = structuredClone(input);

    const result = compareMigrationViewColumnRenames(input);

    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'renamed-output',
          view: { schema: 'public', view: 'active_users' },
          beforeOutputId: 'out_email',
          afterOutputId: 'out_email',
          previousName: 'email',
          nextName: 'contact_email',
          previousOrdinal: 2,
          nextOrdinal: 2,
          sources: [ref],
        },
      ],
    });
    expect(input).toEqual(copy);
  });

  it('supports explicit correspondence across distinct before and after output identities', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('next_id', 'id', 1, 'bigint'),
              col('next_email', 'primary_email', 2, 'text'),
            ],
          },
        ],
      },
      correspondence: [mapCol('out_id', 'next_id'), mapCol('out_email', 'next_email')],
    });

    const result = compareMigrationViewColumnRenames(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'renamed-output',
        view: { schema: 'public', view: 'active_users' },
        beforeOutputId: 'out_email',
        afterOutputId: 'next_email',
        previousName: 'email',
        nextName: 'primary_email',
        previousOrdinal: 2,
        nextOrdinal: 2,
        sources: [ref],
      },
    ]);
  });

  it('reports swapped public column names on stable output identities', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('out_a', 'first_name', 1, 'text'), col('out_b', 'last_name', 2, 'text')],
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
            columns: [col('out_a', 'last_name', 1, 'text'), col('out_b', 'first_name', 2, 'text')],
          },
        ],
      },
      correspondence: [mapCol('out_b', 'out_b'), mapCol('out_a', 'out_a')],
    });

    const result = compareMigrationViewColumnRenames(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'renamed-output',
        view: { schema: 'public', view: 'active_users' },
        beforeOutputId: 'out_a',
        afterOutputId: 'out_a',
        previousName: 'first_name',
        nextName: 'last_name',
        previousOrdinal: 1,
        nextOrdinal: 1,
        sources: [ref],
      },
      {
        code: 'renamed-output',
        view: { schema: 'public', view: 'active_users' },
        beforeOutputId: 'out_b',
        afterOutputId: 'out_b',
        previousName: 'last_name',
        nextName: 'first_name',
        previousOrdinal: 2,
        nextOrdinal: 2,
        sources: [ref],
      },
    ]);
  });

  it('treats column names as case-sensitive', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('out_id', 'ID', 1, 'bigint'), col('out_email', 'email', 2, 'text')],
          },
        ],
      },
    });

    const result = compareMigrationViewColumnRenames(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'renamed-output',
        view: { schema: 'public', view: 'active_users' },
        beforeOutputId: 'out_id',
        afterOutputId: 'out_id',
        previousName: 'id',
        nextName: 'ID',
        previousOrdinal: 1,
        nextOrdinal: 1,
        sources: [ref],
      },
    ]);
  });

  it('reports no rename for a pure reorder', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('out_email', 'email', 1, 'text'), col('out_id', 'id', 2, 'bigint')],
          },
        ],
      },
    });

    const result = compareMigrationViewColumnRenames(input);

    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [],
    });
  });

  it('reports a rename plus movement with previous and next ordinals', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('out_email', 'contact_email', 1, 'text'),
              col('out_id', 'id', 2, 'bigint'),
            ],
          },
        ],
      },
    });

    const result = compareMigrationViewColumnRenames(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'renamed-output',
        view: { schema: 'public', view: 'active_users' },
        beforeOutputId: 'out_email',
        afterOutputId: 'out_email',
        previousName: 'email',
        nextName: 'contact_email',
        previousOrdinal: 2,
        nextOrdinal: 1,
        sources: [ref],
      },
    ]);
  });

  it('does not guess renames from adjacent drops and additions without correspondence', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('out_id', 'id', 1, 'bigint'), col('out_old', 'old_col', 2, 'text')],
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
            columns: [col('out_id', 'id', 1, 'bigint'), col('out_new', 'new_col', 2, 'text')],
          },
        ],
      },
      correspondence: [mapCol('out_id', 'out_id')],
    });

    const result = compareMigrationViewColumnRenames(input);

    expect(result.diagnostics).toEqual([]);
  });

  it('keeps two schemas sharing a view name separate and produces deterministic diagnostics under reordering', () => {
    const earlierRef: MigrationSource = { path: 'migrations/001.sql', line: 3 };
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'reporting',
            view: 'summary',
            complete: true,
            columns: [col('r_total', 'total', 2, 'numeric'), col('r_id', 'id', 1, 'bigint')],
          },
          {
            schema: 'analytics',
            view: 'summary',
            complete: true,
            columns: [col('a_id', 'id', 1, 'bigint'), col('a_score', 'score', 2, 'integer')],
          },
          {
            schema: 'analytics',
            view: 'dropped_view',
            complete: true,
            columns: [col('d_id', 'id', 1, 'bigint')],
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
            columns: [col('a_id', 'id', 1, 'bigint'), col('a_score', 'rating', 2, 'integer')],
          },
          {
            schema: 'reporting',
            view: 'summary',
            complete: true,
            columns: [col('r_total', 'gross_total', 1, 'numeric'), col('r_id', 'id', 2, 'bigint')],
          },
          {
            schema: 'reporting',
            view: 'added_view',
            complete: true,
            columns: [col('n_id', 'id', 1, 'bigint')],
          },
        ],
      },
      correspondence: [
        mapCol('r_total', 'r_total', 'reporting', 'summary'),
        mapCol('a_score', 'a_score', 'analytics', 'summary'),
        mapCol('r_id', 'r_id', 'reporting', 'summary'),
        mapCol('a_id', 'a_id', 'analytics', 'summary'),
      ],
      sources: [ref, earlierRef],
    });

    const result = compareMigrationViewColumnRenames(input);
    const reversed = compareMigrationViewColumnRenames({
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
      correspondence: [...input.correspondence].reverse(),
      sources: [earlierRef, ref],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'renamed-output',
        view: { schema: 'analytics', view: 'summary' },
        beforeOutputId: 'a_score',
        afterOutputId: 'a_score',
        previousName: 'score',
        nextName: 'rating',
        previousOrdinal: 2,
        nextOrdinal: 2,
        sources: [earlierRef, ref],
      },
      {
        code: 'renamed-output',
        view: { schema: 'reporting', view: 'summary' },
        beforeOutputId: 'r_total',
        afterOutputId: 'r_total',
        previousName: 'total',
        nextName: 'gross_total',
        previousOrdinal: 2,
        nextOrdinal: 1,
        sources: [earlierRef, ref],
      },
    ]);
    expect(reversed).toEqual(result);
  });

  it('requires one-to-one correspondence and rejects duplicate or ambiguous mappings', () => {
    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          correspondence: [mapCol('out_id', 'out_id'), mapCol('out_id', 'out_id')],
        }),
      ),
    ).toThrow('duplicate correspondence');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          correspondence: [mapCol('out_id', 'out_id'), mapCol('out_id', 'out_email')],
        }),
      ),
    ).toThrow('ambiguous correspondence');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          correspondence: [mapCol('out_id', 'out_email'), mapCol('out_email', 'out_email')],
        }),
      ),
    ).toThrow('ambiguous correspondence');
  });

  it('rejects unknown views and unknown output identities in correspondence', () => {
    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          correspondence: [mapCol('out_id', 'out_id', 'other', 'active_users')],
        }),
      ),
    ).toThrow('unknown correspondence view');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          correspondence: [mapCol('missing_before', 'out_id')],
        }),
      ),
    ).toThrow('unknown correspondence output');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          correspondence: [mapCol('out_id', 'missing_after')],
        }),
      ),
    ).toThrow('unknown correspondence output');
  });

  it('rejects duplicate output identities, duplicate column names, duplicate ordinals and invalid ordinals', () => {
    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          before: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [col('dup', 'id', 1, 'bigint'), col('dup', 'email', 2, 'text')],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate output id');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [col('out_id', 'id', 1, 'bigint'), col('out_email', 'id', 2, 'text')],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate column');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [col('out_id', 'id', 1, 'bigint'), col('out_email', 'email', 1, 'text')],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate ordinal');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          before: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [col('out_id', 'id', 0, 'bigint')],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid ordinal');
  });

  it('rejects incomplete inventories and incomplete projections', () => {
    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          before: { ...makeInput().before, complete: false },
        }),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          after: { ...makeInput().after, complete: false },
        }),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: false,
                columns: [col('out_id', 'id', 1, 'bigint')],
              },
            ],
          },
        }),
      ),
    ).toThrow('incomplete projection');
  });

  it('rejects malformed, duplicate view, sparse and oversized inputs', () => {
    expect(() =>
      compareMigrationViewColumnRenames(null as unknown as MigrationViewColumnRenameInput),
    ).toThrow('invalid input');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          before: {
            complete: true,
            views: [makeInput().before.views[0]!, makeInput().before.views[0]!],
          },
        }),
      ),
    ).toThrow('duplicate view');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          correspondence: new Array<ViewOutputCorrespondence>(1),
        }),
      ),
    ).toThrow('invalid correspondence');

    expect(() => compareMigrationViewColumnRenames(makeInput({ sources: [] }))).toThrow(
      'invalid input',
    );
    expect(() =>
      compareMigrationViewColumnRenames(makeInput({ sources: new Array<MigrationSource>(1) })),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({ sources: [{ path: '../secret.sql', line: 1 }] }),
      ),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationViewColumnRenames(makeInput({ sources: [ref, { ...ref }] })),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationViewColumnRenames(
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
      compareMigrationViewColumnRenames(
        makeInput({
          before: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'wide_view',
                complete: true,
                columns: Array.from({ length: 1001 }, (_, index) =>
                  col(`o${index}`, `c${index}`, index + 1),
                ),
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid projection');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          after: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [
                  col('out_id', 'id\u0000', 1, 'bigint'),
                  col('out_email', 'email', 2, 'text'),
                ],
              },
            ],
          },
        }),
      ),
    ).toThrow('invalid column');

    expect(() =>
      compareMigrationViewColumnRenames(
        makeInput({
          correspondence: [mapCol('a'.repeat(257), 'out_id')],
        }),
      ),
    ).toThrow('invalid correspondence');
  });
});
