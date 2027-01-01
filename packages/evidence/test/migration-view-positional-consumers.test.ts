import { describe, expect, it } from 'vitest';
import type { MigrationSource } from '../src/migration-column-delta.js';
import type { ViewOutputColumn } from '../src/migration-view-output-delta.js';
import {
  compareMigrationViewPositionalConsumers,
  type MigrationViewPositionalConsumersInput,
  type PositionalConsumerBinding,
  type PositionalViewConsumer,
} from '../src/migration-view-positional-consumers.js';

const col = (name: string, ordinal: number, type = 'text'): ViewOutputColumn => ({
  name,
  ordinal,
  type,
});

const bind = (
  ordinal: number,
  expectedName: string,
  expectedType = 'text',
): PositionalConsumerBinding => ({
  ordinal,
  expectedName,
  expectedType,
});

const ref: MigrationSource = { path: 'migrations/003.sql', line: 22 };

const makeInput = (
  overrides?: Partial<MigrationViewPositionalConsumersInput>,
): MigrationViewPositionalConsumersInput => ({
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
  consumers: [
    {
      id: 'billing-csv-export',
      view: { schema: 'public', view: 'active_users' },
      retained: true,
      bindings: [bind(1, 'id', 'bigint'), bind(2, 'email', 'text')],
    },
  ],
  ...overrides,
});

describe('migration view positional consumers', () => {
  it('reports no regressions for an unchanged projection or a safe append without mutating input', () => {
    const unchanged = makeInput();
    const unchangedCopy = structuredClone(unchanged);

    expect(compareMigrationViewPositionalConsumers(unchanged)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
      staleBindings: [],
    });
    expect(unchanged).toEqual(unchangedCopy);

    const appended = makeInput({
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

    expect(compareMigrationViewPositionalConsumers(appended)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
      staleBindings: [],
    });

    const noSuppliedConsumers = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [col('tenant_id', 1, 'uuid'), col('id', 2, 'bigint')],
          },
        ],
      },
      consumers: [],
    });

    expect(compareMigrationViewPositionalConsumers(noSuppliedConsumers)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
      staleBindings: [],
    });
  });

  it('attributes insertion ahead of two consumed positions using output-order evidence', () => {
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

    expect(compareMigrationViewPositionalConsumers(input)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'positional-consumer-regression',
          consumerId: 'billing-csv-export',
          view: { schema: 'public', view: 'active_users' },
          affectedBindings: [
            {
              ordinal: 1,
              expectedName: 'id',
              expectedType: 'bigint',
              reason: 'name-and-type-changed',
              actualName: 'tenant_id',
              actualType: 'uuid',
            },
            {
              ordinal: 2,
              expectedName: 'email',
              expectedType: 'text',
              reason: 'name-and-type-changed',
              actualName: 'id',
              actualType: 'bigint',
            },
          ],
          underlyingChanges: ['shifted-outputs'],
          sources: [ref],
        },
      ],
      staleBindings: [],
    });
  });

  it('attributes middle insertion ahead of two consumed same-typed positions without flagging unaffected leading bindings', () => {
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
              col('region', 2, 'text'),
              col('email', 3, 'text'),
              col('status', 4, 'text'),
            ],
          },
        ],
      },
      consumers: [
        {
          id: 'notification-feed',
          view: { schema: 'public', view: 'active_users' },
          retained: true,
          bindings: [bind(1, 'id', 'bigint'), bind(2, 'email', 'text'), bind(3, 'status', 'text')],
        },
      ],
    });

    expect(compareMigrationViewPositionalConsumers(input).diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'notification-feed',
        view: { schema: 'public', view: 'active_users' },
        affectedBindings: [
          {
            ordinal: 2,
            expectedName: 'email',
            expectedType: 'text',
            reason: 'name-changed',
            actualName: 'region',
            actualType: 'text',
          },
          {
            ordinal: 3,
            expectedName: 'status',
            expectedType: 'text',
            reason: 'name-changed',
            actualName: 'email',
            actualType: 'text',
          },
        ],
        underlyingChanges: ['shifted-outputs'],
        sources: [ref],
      },
    ]);
  });

  it('ignores unused tail removal while reporting a consumed ordinal that falls outside the new projection', () => {
    const unusedTailRemoved = makeInput({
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

    expect(compareMigrationViewPositionalConsumers(unusedTailRemoved)).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
      staleBindings: [],
    });

    const consumedTailRemoved = makeInput({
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
      consumers: [
        {
          id: 'status-poller',
          view: { schema: 'public', view: 'active_users' },
          retained: true,
          bindings: [bind(1, 'id', 'bigint'), bind(3, 'status', 'text')],
        },
      ],
    });

    expect(compareMigrationViewPositionalConsumers(consumedTailRemoved).diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'status-poller',
        view: { schema: 'public', view: 'active_users' },
        affectedBindings: [
          {
            ordinal: 3,
            expectedName: 'status',
            expectedType: 'text',
            reason: 'outside-projection',
            actualName: null,
            actualType: null,
          },
        ],
        underlyingChanges: ['removed-output'],
        sources: [ref],
      },
    ]);

    const middleRemoved = makeInput({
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
      consumers: [
        {
          id: 'full-row-reader',
          view: { schema: 'public', view: 'active_users' },
          retained: true,
          bindings: [bind(1, 'id', 'bigint'), bind(2, 'email', 'text'), bind(3, 'status', 'text')],
        },
      ],
    });

    expect(compareMigrationViewPositionalConsumers(middleRemoved).diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'full-row-reader',
        view: { schema: 'public', view: 'active_users' },
        affectedBindings: [
          {
            ordinal: 2,
            expectedName: 'email',
            expectedType: 'text',
            reason: 'name-changed',
            actualName: 'status',
            actualType: 'text',
          },
          {
            ordinal: 3,
            expectedName: 'status',
            expectedType: 'text',
            reason: 'outside-projection',
            actualName: null,
            actualType: null,
          },
        ],
        underlyingChanges: ['removed-output'],
        sources: [ref],
      },
    ]);
  });

  it('reports replacement at the same ordinal for name-only, type-only, and name-and-type changes', () => {
    const sameTypeReplacement = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('id', 1, 'bigint'),
              col('contact_email', 2, 'text'),
              col('status', 3, 'text'),
            ],
          },
        ],
      },
    });

    expect(compareMigrationViewPositionalConsumers(sameTypeReplacement).diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'billing-csv-export',
        view: { schema: 'public', view: 'active_users' },
        affectedBindings: [
          {
            ordinal: 2,
            expectedName: 'email',
            expectedType: 'text',
            reason: 'name-changed',
            actualName: 'contact_email',
            actualType: 'text',
          },
        ],
        underlyingChanges: ['removed-output'],
        sources: [ref],
      },
    ]);

    const nameAndTypeReplacement = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('id', 1, 'bigint'),
              col('email_hash', 2, 'bytea'),
              col('status', 3, 'text'),
            ],
          },
        ],
      },
    });

    expect(compareMigrationViewPositionalConsumers(nameAndTypeReplacement).diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'billing-csv-export',
        view: { schema: 'public', view: 'active_users' },
        affectedBindings: [
          {
            ordinal: 2,
            expectedName: 'email',
            expectedType: 'text',
            reason: 'name-and-type-changed',
            actualName: 'email_hash',
            actualType: 'bytea',
          },
        ],
        underlyingChanges: ['removed-output'],
        sources: [ref],
      },
    ]);

    const typeOnlyChange = makeInput({
      after: {
        complete: true,
        views: [
          {
            schema: 'public',
            view: 'active_users',
            complete: true,
            columns: [
              col('id', 1, 'bigint'),
              col('email', 2, 'varchar(255)'),
              col('status', 3, 'text'),
            ],
          },
        ],
      },
    });

    expect(compareMigrationViewPositionalConsumers(typeOnlyChange).diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'billing-csv-export',
        view: { schema: 'public', view: 'active_users' },
        affectedBindings: [
          {
            ordinal: 2,
            expectedName: 'email',
            expectedType: 'text',
            reason: 'type-changed',
            actualName: 'email',
            actualType: 'varchar(255)',
          },
        ],
        underlyingChanges: ['type-changed'],
        sources: [ref],
      },
    ]);
  });

  it('attributes swapped columns using reordered-outputs evidence and combined shifts plus removals', () => {
    const swapped = makeInput({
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
      consumers: [
        {
          id: 'directory-sync',
          view: { schema: 'public', view: 'active_users' },
          retained: true,
          bindings: [bind(1, 'first_name', 'text'), bind(2, 'last_name', 'text')],
        },
      ],
    });

    expect(compareMigrationViewPositionalConsumers(swapped).diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'directory-sync',
        view: { schema: 'public', view: 'active_users' },
        affectedBindings: [
          {
            ordinal: 1,
            expectedName: 'first_name',
            expectedType: 'text',
            reason: 'name-changed',
            actualName: 'last_name',
            actualType: 'text',
          },
          {
            ordinal: 2,
            expectedName: 'last_name',
            expectedType: 'text',
            reason: 'name-changed',
            actualName: 'first_name',
            actualType: 'text',
          },
        ],
        underlyingChanges: ['reordered-outputs'],
        sources: [ref],
      },
    ]);

    const combined = makeInput({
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

    expect(compareMigrationViewPositionalConsumers(combined).diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'billing-csv-export',
        view: { schema: 'public', view: 'active_users' },
        affectedBindings: [
          {
            ordinal: 1,
            expectedName: 'id',
            expectedType: 'bigint',
            reason: 'name-and-type-changed',
            actualName: 'tenant_id',
            actualType: 'uuid',
          },
          {
            ordinal: 2,
            expectedName: 'email',
            expectedType: 'text',
            reason: 'name-and-type-changed',
            actualName: 'id',
            actualType: 'bigint',
          },
        ],
        underlyingChanges: ['removed-output', 'shifted-outputs'],
        sources: [ref],
      },
    ]);
  });

  it('does not report regressions for stale bindings that did not match the previous projection', () => {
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
      consumers: [
        {
          id: 'stale-consumer',
          view: { schema: 'public', view: 'active_users' },
          retained: true,
          bindings: [
            bind(1, 'user_id', 'bigint'),
            bind(2, 'email', 'varchar'),
            bind(5, 'legacy', 'text'),
          ],
        },
        {
          id: 'unknown-view-consumer',
          view: { schema: 'reporting', view: 'active_users' },
          retained: true,
          bindings: [bind(1, 'id', 'bigint')],
        },
        {
          id: 'mixed-consumer',
          view: { schema: 'public', view: 'active_users' },
          retained: true,
          bindings: [bind(1, 'id', 'bigint'), bind(2, 'wrong_name', 'text')],
        },
      ],
    });

    const result = compareMigrationViewPositionalConsumers(input);

    expect(result.diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'mixed-consumer',
        view: { schema: 'public', view: 'active_users' },
        affectedBindings: [
          {
            ordinal: 1,
            expectedName: 'id',
            expectedType: 'bigint',
            reason: 'name-and-type-changed',
            actualName: 'tenant_id',
            actualType: 'uuid',
          },
        ],
        underlyingChanges: ['shifted-outputs'],
        sources: [ref],
      },
    ]);

    expect(result.staleBindings).toEqual([
      {
        consumerId: 'mixed-consumer',
        view: { schema: 'public', view: 'active_users' },
        ordinal: 2,
        expectedName: 'wrong_name',
        expectedType: 'text',
        reason: 'projection-mismatch',
        actualPrevious: { name: 'email', ordinal: 2, type: 'text' },
      },
      {
        consumerId: 'stale-consumer',
        view: { schema: 'public', view: 'active_users' },
        ordinal: 1,
        expectedName: 'user_id',
        expectedType: 'bigint',
        reason: 'projection-mismatch',
        actualPrevious: { name: 'id', ordinal: 1, type: 'bigint' },
      },
      {
        consumerId: 'stale-consumer',
        view: { schema: 'public', view: 'active_users' },
        ordinal: 2,
        expectedName: 'email',
        expectedType: 'varchar',
        reason: 'projection-mismatch',
        actualPrevious: { name: 'email', ordinal: 2, type: 'text' },
      },
      {
        consumerId: 'stale-consumer',
        view: { schema: 'public', view: 'active_users' },
        ordinal: 5,
        expectedName: 'legacy',
        expectedType: 'text',
        reason: 'ordinal-not-in-before',
        actualPrevious: null,
      },
      {
        consumerId: 'unknown-view-consumer',
        view: { schema: 'reporting', view: 'active_users' },
        ordinal: 1,
        expectedName: 'id',
        expectedType: 'bigint',
        reason: 'view-not-in-before',
        actualPrevious: null,
      },
    ]);
  });

  it('skips non-retained consumers and dropped views while keeping same-named views in different schemas separate and deterministic', () => {
    const earlierRef: MigrationSource = { path: 'migrations/003.sql', line: 5 };
    const input: MigrationViewPositionalConsumersInput = {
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
            columns: [col('id', 1, 'bigint'), col('score', 2, 'integer')],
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
        ],
      },
      sources: [ref, earlierRef],
      consumers: [
        {
          id: 'z-consumer',
          view: { schema: 'reporting', view: 'summary' },
          retained: true,
          bindings: [bind(2, 'total', 'numeric'), bind(1, 'id', 'bigint')],
        },
        {
          id: 'a-consumer',
          view: { schema: 'reporting', view: 'summary' },
          retained: true,
          bindings: [bind(1, 'id', 'bigint')],
        },
        {
          id: 'updated-consumer',
          view: { schema: 'reporting', view: 'summary' },
          retained: false,
          bindings: [bind(1, 'id', 'bigint')],
        },
        {
          id: 'analytics-consumer',
          view: { schema: 'analytics', view: 'summary' },
          retained: true,
          bindings: [bind(1, 'id', 'bigint'), bind(2, 'score', 'integer')],
        },
        {
          id: 'dropped-view-consumer',
          view: { schema: 'analytics', view: 'dropped_view' },
          retained: true,
          bindings: [bind(1, 'id', 'bigint')],
        },
        {
          id: 'case-mismatch-consumer',
          view: { schema: 'Reporting', view: 'summary' },
          retained: true,
          bindings: [bind(1, 'id', 'bigint')],
        },
      ],
    };

    const result = compareMigrationViewPositionalConsumers(input);
    const reversed = compareMigrationViewPositionalConsumers({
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
      sources: [earlierRef, ref],
      consumers: [...input.consumers]
        .reverse()
        .map((consumer) => ({ ...consumer, bindings: [...consumer.bindings].reverse() })),
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'positional-consumer-regression',
        consumerId: 'a-consumer',
        view: { schema: 'reporting', view: 'summary' },
        affectedBindings: [
          {
            ordinal: 1,
            expectedName: 'id',
            expectedType: 'bigint',
            reason: 'name-and-type-changed',
            actualName: 'tenant_id',
            actualType: 'uuid',
          },
        ],
        underlyingChanges: ['shifted-outputs'],
        sources: [earlierRef, ref],
      },
      {
        code: 'positional-consumer-regression',
        consumerId: 'z-consumer',
        view: { schema: 'reporting', view: 'summary' },
        affectedBindings: [
          {
            ordinal: 1,
            expectedName: 'id',
            expectedType: 'bigint',
            reason: 'name-and-type-changed',
            actualName: 'tenant_id',
            actualType: 'uuid',
          },
          {
            ordinal: 2,
            expectedName: 'total',
            expectedType: 'numeric',
            reason: 'name-and-type-changed',
            actualName: 'id',
            actualType: 'bigint',
          },
        ],
        underlyingChanges: ['shifted-outputs'],
        sources: [earlierRef, ref],
      },
    ]);
    expect(result.staleBindings).toEqual([
      {
        consumerId: 'case-mismatch-consumer',
        view: { schema: 'Reporting', view: 'summary' },
        ordinal: 1,
        expectedName: 'id',
        expectedType: 'bigint',
        reason: 'view-not-in-before',
        actualPrevious: null,
      },
    ]);
    expect(reversed).toEqual(result);
  });

  it('delegates inventory, projection, and source validation to view output delta and order checks', () => {
    expect(() =>
      compareMigrationViewPositionalConsumers(
        null as unknown as MigrationViewPositionalConsumersInput,
      ),
    ).toThrow('invalid input');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({ before: { ...makeInput().before, complete: false } }),
      ),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationViewPositionalConsumers(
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

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          sources: [{ path: '../secret.sql', line: 1 }],
        }),
      ),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          before: {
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
  });

  it('rejects malformed, sparse, duplicate, and oversized consumer definitions', () => {
    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({ consumers: null as unknown as PositionalViewConsumer[] }),
      ),
    ).toThrow('invalid consumers');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({ consumers: new Array<PositionalViewConsumer>(1) }),
      ),
    ).toThrow('invalid consumer');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: '   ',
              view: { schema: 'public', view: 'active_users' },
              retained: true,
              bindings: [bind(1, 'id', 'bigint')],
            },
          ],
        }),
      ),
    ).toThrow('invalid consumer');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: 'dup',
              view: { schema: 'public', view: 'active_users' },
              retained: true,
              bindings: [bind(1, 'id', 'bigint')],
            },
            {
              id: 'dup',
              view: { schema: 'public', view: 'active_users' },
              retained: false,
              bindings: [bind(1, 'id', 'bigint')],
            },
          ],
        }),
      ),
    ).toThrow('duplicate consumer');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: 'bad-retained',
              view: { schema: 'public', view: 'active_users' },
              retained: 'yes' as unknown as boolean,
              bindings: [bind(1, 'id', 'bigint')],
            },
          ],
        }),
      ),
    ).toThrow('invalid consumer');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: 'empty-bindings',
              view: { schema: 'public', view: 'active_users' },
              retained: true,
              bindings: [],
            },
          ],
        }),
      ),
    ).toThrow('invalid consumer');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: 'sparse-bindings',
              view: { schema: 'public', view: 'active_users' },
              retained: true,
              bindings: new Array<PositionalConsumerBinding>(1),
            },
          ],
        }),
      ),
    ).toThrow('invalid binding');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: 'dup-ordinal',
              view: { schema: 'public', view: 'active_users' },
              retained: true,
              bindings: [bind(1, 'id', 'bigint'), bind(1, 'email', 'text')],
            },
          ],
        }),
      ),
    ).toThrow('duplicate ordinal');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: 'zero-ordinal',
              view: { schema: 'public', view: 'active_users' },
              retained: true,
              bindings: [bind(0, 'id', 'bigint')],
            },
          ],
        }),
      ),
    ).toThrow('invalid ordinal');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: 'bad-view',
              view: { schema: '', view: 'active_users' },
              retained: true,
              bindings: [bind(1, 'id', 'bigint')],
            },
          ],
        }),
      ),
    ).toThrow('invalid view identity');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: 'control-char',
              view: { schema: 'public', view: 'active_users' },
              retained: true,
              bindings: [bind(1, 'id\n', 'bigint')],
            },
          ],
        }),
      ),
    ).toThrow('invalid binding');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: Array.from({ length: 1001 }, (_, index) => ({
            id: `consumer_${index}`,
            view: { schema: 'public', view: 'active_users' },
            retained: true,
            bindings: [bind(1, 'id', 'bigint')],
          })),
        }),
      ),
    ).toThrow('invalid consumers');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: [
            {
              id: 'too-many-bindings',
              view: { schema: 'public', view: 'active_users' },
              retained: true,
              bindings: Array.from({ length: 1001 }, (_, index) => bind(index + 1, `c${index}`)),
            },
          ],
        }),
      ),
    ).toThrow('invalid consumer');

    expect(() =>
      compareMigrationViewPositionalConsumers(
        makeInput({
          consumers: Array.from({ length: 101 }, (_, c) => ({
            id: `consumer_${c}`,
            view: { schema: 'public', view: 'active_users' },
            retained: true,
            bindings: Array.from({ length: 1000 }, (_, b) => bind(b + 1, `c${b}`)),
          })),
        }),
      ),
    ).toThrow('invalid consumers');
  });
});
