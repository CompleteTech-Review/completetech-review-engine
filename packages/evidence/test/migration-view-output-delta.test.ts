import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import {
  compareMigrationViewOutputs,
  type MigrationViewOutputDeltaInput,
  type ViewOutputColumn,
} from '../src/migration-view-output-delta.js';

const col = (name: string, ordinal: number, type = 'text'): ViewOutputColumn => ({
  name,
  ordinal,
  type,
});

const ref: MigrationSource = { path: 'migrations/001.sql', line: 12 };

const makeInput = (
  overrides?: Partial<MigrationViewOutputDeltaInput>,
): MigrationViewOutputDeltaInput => ({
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
        columns: [col('id', 1, 'bigint'), col('email', 2, 'text')],
      },
    ],
  },
  sources: [ref],
  ...overrides,
});

describe('migration view output delta', () => {
  it('allows an appended column without reporting a reorder', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('id', 1, 'bigint'), col('email', 2, 'text'), col('role', 3, 'text')],
          },
        ],
      },
    });
    const copy = structuredClone(input);

    const result = compareMigrationViewOutputs(input);

    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [],
    });
    expect(input).toEqual(copy);
  });

  it('distinguishes an insertion in front from a relative reorder', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('tenant_id', 1, 'uuid'), col('id', 2, 'bigint'), col('email', 3, 'text')],
          },
        ],
      },
    });

    const result = compareMigrationViewOutputs(input);

    expect(result.diagnostics).toEqual([]);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
  });

  it('reports a swapped pair as a relative reorder', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('email', 1, 'text'), col('id', 2, 'bigint')],
          },
        ],
      },
    });

    const result = compareMigrationViewOutputs(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'reordered-outputs',
        view: { schema: 'public', view: 'active_users' },
        previousOrder: ['id', 'email'],
        nextOrder: ['email', 'id'],
        sources: [ref],
      },
    ]);
  });

  it('reports a type change on a retained output column', () => {
    const input = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('id', 1, 'integer'), col('email', 2, 'text')],
          },
        ],
      },
    });

    const result = compareMigrationViewOutputs(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'type-changed',
        view: { schema: 'public', view: 'active_users' },
        column: 'id',
        previousType: 'bigint',
        nextType: 'integer',
        sources: [ref],
      },
    ]);
  });

  it('reports removed outputs without treating removal as a reorder', () => {
    const input = makeInput({
      before: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('id', 1, 'bigint'), col('middle', 2, 'text'), col('email', 3, 'text')],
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
            columns: [col('id', 1, 'bigint'), col('email', 2, 'text')],
          },
        ],
      },
    });

    const result = compareMigrationViewOutputs(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'removed-output',
        view: { schema: 'public', view: 'active_users' },
        column: 'middle',
        previousOrdinal: 2,
        sources: [ref],
      },
    ]);
  });

  it('keeps two schemas sharing a view name separate and produces deterministic diagnostics', () => {
    const otherRef: MigrationSource = { path: 'migrations/001.sql', line: 5 };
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
            columns: [col('id', 1, 'text')],
          },
          {
            schema: 'reporting',
            view: 'summary',
            complete: true,
            columns: [col('total', 1, 'numeric'), col('id', 2, 'bigint')],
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

    const result = compareMigrationViewOutputs(input);
    const reversed = compareMigrationViewOutputs({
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
        code: 'removed-output',
        view: { schema: 'analytics', view: 'summary' },
        column: 'score',
        previousOrdinal: 2,
        sources: [otherRef, ref],
      },
      {
        code: 'type-changed',
        view: { schema: 'analytics', view: 'summary' },
        column: 'id',
        previousType: 'bigint',
        nextType: 'text',
        sources: [otherRef, ref],
      },
      {
        code: 'reordered-outputs',
        view: { schema: 'reporting', view: 'summary' },
        previousOrder: ['id', 'total'],
        nextOrder: ['total', 'id'],
        sources: [otherRef, ref],
      },
    ]);
    expect(reversed).toEqual(result);
  });

  it('rejects ambiguous ordinals and duplicate column names within a projection', () => {
    expect(() =>
      compareMigrationViewOutputs(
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

    expect(() =>
      compareMigrationViewOutputs(
        makeInput({
          before: {
            complete: true,
            views: [
              {
                schema: 'public',
                view: 'active_users',
                complete: true,
                columns: [col('id', 1, 'bigint'), col('id', 2, 'text')],
              },
            ],
          },
        }),
      ),
    ).toThrow('duplicate column');

    expect(() =>
      compareMigrationViewOutputs(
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
      compareMigrationViewOutputs(
        makeInput({
          before: { ...makeInput().before, complete: false },
        }),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewOutputs(
        makeInput({
          after: { ...makeInput().after, complete: false },
        }),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewOutputs(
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

  it('rejects duplicate view identities, malformed sources and oversized inputs', () => {
    expect(() =>
      compareMigrationViewOutputs(
        makeInput({
          before: {
            complete: true,
            views: [makeInput().before.views[0]!, makeInput().before.views[0]!],
          },
        }),
      ),
    ).toThrow('duplicate view');

    expect(() => compareMigrationViewOutputs(makeInput({ sources: [] }))).toThrow('invalid input');
    expect(() =>
      compareMigrationViewOutputs(makeInput({ sources: new Array<MigrationSource>(1) })),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationViewOutputs(makeInput({ sources: [{ path: '../secret.sql', line: 1 }] })),
    ).toThrow('invalid source');
    expect(() => compareMigrationViewOutputs(makeInput({ sources: [ref, { ...ref }] }))).toThrow(
      'invalid source',
    );
    expect(() =>
      compareMigrationViewOutputs(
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
      compareMigrationViewOutputs(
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
