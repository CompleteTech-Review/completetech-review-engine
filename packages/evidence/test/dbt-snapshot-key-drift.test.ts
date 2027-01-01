import { describe, expect, it } from 'vitest';
import {
  DBT_SNAPSHOT_KEY_DRIFT_VERSION,
  checkDbtSnapshotKeyDrift,
  type DbtSnapshotKeyEntry,
  type DbtSnapshotKeyValue,
} from '../src/dbt-snapshot-key-drift.js';

const entry = (
  unique_id: string,
  unique_key: DbtSnapshotKeyValue,
  options: {
    name?: string;
    package_name?: string;
    strategy?: string | null;
    file?: string;
    line?: number;
  } = {},
): DbtSnapshotKeyEntry => {
  const parts = unique_id.split('.');
  return {
    unique_id,
    package_name: options.package_name ?? parts[1] ?? 'pkg',
    name: options.name ?? parts[2] ?? 'snap',
    ...(options.strategy !== undefined ? { strategy: options.strategy } : {}),
    unique_key,
    source: { file: options.file ?? 'snapshots/orders.sql', line: options.line ?? 1 },
  };
};

describe('checkDbtSnapshotKeyDrift', () => {
  it('treats an unchanged key under a strategy change as unchanged', () => {
    const result = checkDbtSnapshotKeyDrift({
      before: {
        complete: true,
        snapshots: [
          entry(
            'snapshot.pkg.orders',
            { kind: 'identifier', value: 'order_id' },
            { strategy: 'timestamp', file: 'snapshots/orders.sql', line: 3 },
          ),
        ],
      },
      after: {
        complete: true,
        snapshots: [
          entry(
            'snapshot.pkg.orders',
            { kind: 'list', values: ['order_id'] },
            { strategy: 'check', file: 'snapshots/orders.sql', line: 4 },
          ),
        ],
      },
    });

    expect(result).toEqual({
      validatorVersion: DBT_SNAPSHOT_KEY_DRIFT_VERSION,
      evidenceLevel: 'model_inferred',
      inventoryComplete: true,
      observations: [
        {
          unique_id: 'snapshot.pkg.orders',
          name: 'orders',
          package_name: 'pkg',
          status: 'unchanged',
          beforeKey: ['order_id'],
          afterKey: ['order_id'],
          addedComponents: [],
          removedComponents: [],
          reordered: false,
          beforeStrategy: 'timestamp',
          afterStrategy: 'check',
          beforeSource: { file: 'snapshots/orders.sql', line: 3 },
          afterSource: { file: 'snapshots/orders.sql', line: 4 },
          evidenceLevel: 'model_inferred',
        },
      ],
      removed: [],
      added: [],
      diagnostics: [],
    });
  });

  it('distinguishes added or removed composite key components from a pure reorder', () => {
    const result = checkDbtSnapshotKeyDrift({
      before: {
        complete: true,
        snapshots: [
          entry(
            'snapshot.pkg.reordered',
            { kind: 'list', values: ['tenant_id', 'order_id'] },
            { line: 10 },
          ),
          entry(
            'snapshot.pkg.added',
            { kind: 'list', values: ['tenant_id', 'order_id'] },
            { line: 20 },
          ),
          entry(
            'snapshot.pkg.removed',
            { kind: 'list', values: ['tenant_id', 'order_id', 'line_id'] },
            { line: 30 },
          ),
        ],
      },
      after: {
        complete: true,
        snapshots: [
          entry(
            'snapshot.pkg.reordered',
            { kind: 'list', values: ['order_id', 'tenant_id'] },
            { line: 11 },
          ),
          entry(
            'snapshot.pkg.added',
            { kind: 'list', values: ['order_id', 'tenant_id', 'line_id'] },
            { line: 21 },
          ),
          entry(
            'snapshot.pkg.removed',
            { kind: 'list', values: ['tenant_id', 'line_id'] },
            { line: 31 },
          ),
        ],
      },
    });

    expect(
      result.observations.map(
        ({ unique_id, status, addedComponents, removedComponents, reordered }) => ({
          unique_id,
          status,
          addedComponents,
          removedComponents,
          reordered,
        }),
      ),
    ).toEqual([
      {
        unique_id: 'snapshot.pkg.added',
        status: 'components-changed',
        addedComponents: ['line_id'],
        removedComponents: [],
        reordered: true,
      },
      {
        unique_id: 'snapshot.pkg.removed',
        status: 'components-changed',
        addedComponents: [],
        removedComponents: ['order_id'],
        reordered: false,
      },
      {
        unique_id: 'snapshot.pkg.reordered',
        status: 'reordered',
        addedComponents: [],
        removedComponents: [],
        reordered: true,
      },
    ]);
  });

  it('keeps equal snapshot names in separate packages distinct by unique_id', () => {
    const result = checkDbtSnapshotKeyDrift({
      before: {
        complete: true,
        snapshots: [
          entry(
            'snapshot.beta.customers',
            { kind: 'identifier', value: 'customer_id' },
            { file: 'beta/customers.sql', line: 5 },
          ),
          entry(
            'snapshot.alpha.customers',
            { kind: 'identifier', value: 'customer_id' },
            { file: 'alpha/customers.sql', line: 2 },
          ),
        ],
      },
      after: {
        complete: true,
        snapshots: [
          entry(
            'snapshot.alpha.customers',
            { kind: 'identifier', value: 'account_id' },
            { file: 'alpha/customers.sql', line: 3 },
          ),
          entry(
            'snapshot.beta.customers',
            { kind: 'identifier', value: 'customer_id' },
            { file: 'beta/customers.sql', line: 5 },
          ),
        ],
      },
    });

    expect(
      result.observations.map(({ unique_id, package_name, name, status, beforeSource }) => ({
        unique_id,
        package_name,
        name,
        status,
        beforeSource,
      })),
    ).toEqual([
      {
        unique_id: 'snapshot.alpha.customers',
        package_name: 'alpha',
        name: 'customers',
        status: 'components-changed',
        beforeSource: { file: 'alpha/customers.sql', line: 2 },
      },
      {
        unique_id: 'snapshot.beta.customers',
        package_name: 'beta',
        name: 'customers',
        status: 'unchanged',
        beforeSource: { file: 'beta/customers.sql', line: 5 },
      },
    ]);
  });

  it('handles a duplicated key component in a composite list and rejects duplicate unique_ids', () => {
    const duplicateComponent = checkDbtSnapshotKeyDrift({
      before: {
        complete: true,
        snapshots: [entry('snapshot.pkg.dup', { kind: 'list', values: ['order_id', 'order_id'] })],
      },
      after: {
        complete: true,
        snapshots: [entry('snapshot.pkg.dup', { kind: 'identifier', value: 'order_id' })],
      },
    });

    expect(duplicateComponent.observations[0]).toMatchObject({
      unique_id: 'snapshot.pkg.dup',
      status: 'components-changed',
      beforeKey: ['order_id', 'order_id'],
      afterKey: ['order_id'],
      addedComponents: [],
      removedComponents: ['order_id'],
      reordered: false,
    });

    expect(() =>
      checkDbtSnapshotKeyDrift({
        before: {
          complete: true,
          snapshots: [
            entry('snapshot.pkg.same', { kind: 'identifier', value: 'id' }, { line: 1 }),
            entry('snapshot.pkg.same', { kind: 'identifier', value: 'id' }, { line: 2 }),
          ],
        },
        after: { complete: true, snapshots: [] },
      }),
    ).toThrow('invalid normalized input');
  });

  it('records removed and added snapshots separately from retained observations', () => {
    const result = checkDbtSnapshotKeyDrift({
      before: {
        complete: true,
        snapshots: [
          entry(
            'snapshot.pkg.old',
            { kind: 'identifier', value: 'old_id' },
            { file: 'snapshots/old.sql', line: 7 },
          ),
        ],
      },
      after: {
        complete: true,
        snapshots: [
          entry(
            'snapshot.pkg.new',
            { kind: 'identifier', value: 'new_id' },
            { file: 'snapshots/new.sql', line: 9 },
          ),
        ],
      },
    });

    expect(result.observations).toEqual([]);
    expect(result.removed).toEqual([
      {
        unique_id: 'snapshot.pkg.old',
        name: 'old',
        package_name: 'pkg',
        source: { file: 'snapshots/old.sql', line: 7 },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.added).toEqual([
      {
        unique_id: 'snapshot.pkg.new',
        name: 'new',
        package_name: 'pkg',
        source: { file: 'snapshots/new.sql', line: 9 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('avoids row identity claims for SQL expressions, unresolved macros and missing extraction', () => {
    const result = checkDbtSnapshotKeyDrift({
      before: {
        complete: true,
        snapshots: [
          entry('snapshot.pkg.expr', { kind: 'sql-expression', raw: "concat(a, '-', b)" }),
          entry('snapshot.pkg.macro', { kind: 'unresolved-macro', raw: "{{ var('pk') }}" }),
          entry('snapshot.pkg.missing', { kind: 'missing' }),
        ],
      },
      after: {
        complete: true,
        snapshots: [
          entry('snapshot.pkg.expr', { kind: 'identifier', value: 'id' }),
          entry('snapshot.pkg.macro', { kind: 'unresolved-macro', raw: "{{ var('pk') }}" }),
          entry('snapshot.pkg.missing', { kind: 'identifier', value: 'id' }),
        ],
      },
    });

    expect(
      result.observations.map(
        ({ unique_id, status, beforeKey, afterKey, addedComponents, removedComponents }) => ({
          unique_id,
          status,
          beforeKey,
          afterKey,
          addedComponents,
          removedComponents,
        }),
      ),
    ).toEqual([
      {
        unique_id: 'snapshot.pkg.expr',
        status: 'unknown-configuration',
        beforeKey: null,
        afterKey: ['id'],
        addedComponents: [],
        removedComponents: [],
      },
      {
        unique_id: 'snapshot.pkg.macro',
        status: 'unknown-configuration',
        beforeKey: null,
        afterKey: null,
        addedComponents: [],
        removedComponents: [],
      },
      {
        unique_id: 'snapshot.pkg.missing',
        status: 'unknown-configuration',
        beforeKey: null,
        afterKey: ['id'],
        addedComponents: [],
        removedComponents: [],
      },
    ]);
  });

  it('refuses comparisons when either inventory is incomplete', () => {
    const result = checkDbtSnapshotKeyDrift({
      before: {
        complete: false,
        snapshots: [entry('snapshot.pkg.one', { kind: 'identifier', value: 'id' })],
      },
      after: {
        complete: true,
        snapshots: [],
      },
    });

    expect(result.inventoryComplete).toBe(false);
    expect(result.observations).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(result.added).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'incomplete-inventory', side: 'before' }]);
  });

  it('rejects malformed and unbounded inputs', () => {
    expect(() =>
      checkDbtSnapshotKeyDrift({
        before: {
          complete: true,
          snapshots: [entry('snapshot.pkg.bad', { kind: 'identifier', value: 'coalesce(a, b)' })],
        },
        after: { complete: true, snapshots: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkDbtSnapshotKeyDrift({
        before: {
          complete: true,
          snapshots: Array.from({ length: 1001 }, (_, index) =>
            entry(`snapshot.pkg.s${index}`, { kind: 'identifier', value: 'id' }),
          ),
        },
        after: { complete: true, snapshots: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});
