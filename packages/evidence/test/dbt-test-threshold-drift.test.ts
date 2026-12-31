import { describe, expect, it } from 'vitest';
import {
  DBT_TEST_THRESHOLD_DRIFT_VERSION,
  compareDbtTestThresholdDrift,
  type DbtAcceptedValuesManifest,
} from '../src/dbt-test-threshold-drift.js';

const model = (
  uniqueId: string,
  options: { version?: string | number | null; columns?: string[] } = {},
) => ({
  uniqueId,
  ...(options.version !== undefined ? { version: options.version } : {}),
  ...(options.columns !== undefined ? { columns: options.columns } : {}),
});

const testDef = (
  uniqueId: string,
  modelId: string,
  columnName: string,
  values: unknown[] | undefined,
  options: {
    modelVersion?: string | number | null;
    kind?: string;
    severity?: string;
    where?: string | null;
    sourceRef?: string;
    dynamic?: boolean;
  } = {},
) => ({
  uniqueId,
  modelId,
  columnName,
  kind: options.kind ?? 'accepted_values',
  ...(options.modelVersion !== undefined ? { modelVersion: options.modelVersion } : {}),
  ...(options.severity !== undefined ? { severity: options.severity } : {}),
  ...(options.where !== undefined ? { where: options.where } : {}),
  ...(options.sourceRef !== undefined ? { sourceRef: options.sourceRef } : {}),
  ...(options.dynamic !== undefined ? { dynamic: options.dynamic } : {}),
  ...(values !== undefined ? { values } : {}),
});

const manifest = (
  models: DbtAcceptedValuesManifest['models'],
  tests: DbtAcceptedValuesManifest['tests'],
  complete = true,
): DbtAcceptedValuesManifest => ({
  complete,
  models,
  tests,
});

describe('compareDbtTestThresholdDrift', () => {
  it('compares trimmed filters without changing internal whitespace', () => {
    const compare = (baseWhere: string, headWhere: string) => {
      const m = model('model.pkg.orders');
      return compareDbtTestThresholdDrift({
        base: manifest(
          [m],
          [testDef('test.pkg.status', m.uniqueId, 'status', ['x'], { where: baseWhere })],
        ),
        head: manifest(
          [m],
          [
            testDef('test.pkg.status', m.uniqueId, 'status', ['x', 'y'], {
              where: headWhere,
              severity: 'warn',
            }),
          ],
        ),
      });
    };

    for (const [baseWhere, headWhere] of [
      ["name = 'a  b'", "name = 'a b'"],
      ['"a  b" = 1', '"a b" = 1'],
      ['name  = 1', 'name = 1'],
    ]) {
      const result = compare(baseWhere!, headWhere!);
      expect(result.findings).toEqual([]);
      expect(result.removedTests).toEqual([]);
      expect(result.severityChanges).toEqual([]);
      expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'unmatched-filter' })]);
    }

    const same = compare("  name = 'a  b'\n", "name = 'a  b'");
    expect(same.findings).toEqual([expect.objectContaining({ code: 'accepted-values-widened' })]);
    expect(same.diagnostics).toEqual([]);
  });

  it('identifies newly admitted literal values without leaking raw business values', () => {
    const base = manifest(
      [model('model.pkg.orders', { version: 1, columns: ['status'] })],
      [
        testDef(
          'test.pkg.orders_status',
          'model.pkg.orders',
          'status',
          ['secret_pending', 'secret_paid'],
          {
            modelVersion: 1,
            severity: 'error',
            sourceRef: 'models/orders.yml',
          },
        ),
      ],
    );
    const head = manifest(
      [model('model.pkg.orders', { version: 1, columns: ['status'] })],
      [
        testDef(
          'test.pkg.orders_status',
          'model.pkg.orders',
          'status',
          ['secret_paid', 'secret_pending', 'secret_waived'],
          {
            modelVersion: 1,
            severity: 'error',
            sourceRef: 'models/orders.yml',
          },
        ),
      ],
    );

    const result = compareDbtTestThresholdDrift({ base, head });

    expect(result.validatorVersion).toBe(DBT_TEST_THRESHOLD_DRIFT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([
      {
        code: 'accepted-values-widened',
        testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
        modelId: 'model.pkg.orders',
        modelVersion: '1',
        columnName: 'status',
        previousValueCount: 2,
        currentValueCount: 3,
        addedCount: 1,
        removedCount: 0,
        sourceRefs: ['models/orders.yml'],
        evidenceLevel: 'model_inferred',
        advisory: true,
      },
    ]);
    expect(result.removedTests).toEqual([]);
    expect(result.severityChanges).toEqual([]);
    expect(result.diagnostics).toEqual([]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret_pending');
    expect(serialized).not.toContain('secret_paid');
    expect(serialized).not.toContain('secret_waived');
  });

  it('pairs accepted-values tests when dbt changes their unique ID', () => {
    const base = manifest(
      [model('model.pkg.orders', { version: 1, columns: ['status'] })],
      [
        testDef(
          'test.pkg.orders_status__placed__shipped.oldhash',
          'model.pkg.orders',
          'status',
          ['placed', 'shipped'],
          { modelVersion: 1 },
        ),
      ],
    );
    const head = manifest(
      [model('model.pkg.orders', { version: 1, columns: ['status'] })],
      [
        testDef(
          'test.pkg.orders_status__placed__shipped__waived.newhash',
          'model.pkg.orders',
          'status',
          ['placed', 'shipped', 'waived'],
          { modelVersion: 1 },
        ),
      ],
    );

    const result = compareDbtTestThresholdDrift({ base, head });

    expect(result.findings).toEqual([
      {
        code: 'accepted-values-widened',
        testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
        modelId: 'model.pkg.orders',
        modelVersion: '1',
        columnName: 'status',
        previousValueCount: 2,
        currentValueCount: 3,
        addedCount: 1,
        removedCount: 0,
        sourceRefs: [],
        evidenceLevel: 'model_inferred',
        advisory: true,
      },
    ]);
    expect(result.removedTests).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    for (const literal of ['placed', 'shipped', 'waived']) {
      expect(JSON.stringify(result)).not.toContain(literal);
    }
  });

  it('keeps dbt IDs out of removals, severity changes and every test diagnostic', () => {
    const m = model('model.pkg.orders');
    const base = manifest(
      [m],
      [
        testDef('test.pkg.removed__secret_removed', m.uniqueId, 'removed', ['secret_removed']),
        testDef('test.pkg.severity__secret_severity', m.uniqueId, 'severity', ['secret_severity'], {
          severity: 'error',
        }),
        testDef('test.pkg.dynamic__secret_dynamic', m.uniqueId, 'dynamic', ['secret_dynamic'], {
          dynamic: true,
        }),
        testDef('test.pkg.missing__secret_missing', m.uniqueId, 'missing', undefined),
        testDef('test.pkg.filter__secret_filter', m.uniqueId, 'filter', ['secret_filter'], {
          where: 'active',
        }),
        testDef('test.pkg.dup__secret_dup_a', m.uniqueId, 'dup', ['secret_dup_a']),
        testDef('test.pkg.dup__secret_dup_b', m.uniqueId, 'dup', ['secret_dup_b']),
      ],
    );
    const head = manifest(
      [m],
      [
        testDef(
          'test.pkg.severity__secret_severity_new',
          m.uniqueId,
          'severity',
          ['secret_severity'],
          { severity: 'warn' },
        ),
        testDef('test.pkg.dynamic__secret_dynamic_new', m.uniqueId, 'dynamic', ['secret_dynamic']),
        testDef('test.pkg.missing__secret_missing_new', m.uniqueId, 'missing', ['secret_missing']),
        testDef('test.pkg.filter__secret_filter_new', m.uniqueId, 'filter', ['secret_filter'], {
          where: 'enabled',
        }),
        testDef('test.pkg.dup__secret_dup_new', m.uniqueId, 'dup', ['secret_dup_a']),
      ],
    );
    const result = compareDbtTestThresholdDrift({ base, head });
    expect(result.removedTests).toHaveLength(1);
    expect(result.severityChanges).toHaveLength(1);
    expect(result.diagnostics.map((d) => d.code).sort()).toEqual([
      'ambiguous-duplicate',
      'dynamic-expression',
      'incomplete-test',
      'unmatched-filter',
    ]);
    expect(JSON.stringify(result)).not.toContain('secret_');
    for (const item of [...result.removedTests, ...result.severityChanges, ...result.diagnostics]) {
      expect(item).toMatchObject({
        testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
        sourceRefs: [],
      });
    }
    const reversed = compareDbtTestThresholdDrift({
      base: { ...base, tests: [...base.tests].reverse() },
      head,
    });
    expect(reversed).toEqual(result);
  });

  it('does not invent source references for duplicate models on either side', () => {
    const m = model('model.pkg.orders');
    for (const side of ['base', 'head'] as const) {
      const single = manifest([m], []);
      const duplicate = manifest([m, m], []);
      const result = compareDbtTestThresholdDrift({
        base: side === 'base' ? duplicate : single,
        head: side === 'head' ? duplicate : single,
      });
      expect(result.diagnostics).toEqual([
        {
          code: 'ambiguous-duplicate',
          side,
          scope: 'model',
          modelId: m.uniqueId,
          modelVersion: null,
          duplicateCount: 2,
          sourceRefs: [],
          evidenceLevel: 'model_inferred',
        },
      ]);
    }
  });

  it('produces no drift findings for a corrected or narrowed accepted-values test', () => {
    const base = manifest(
      [model('model.pkg.orders')],
      [
        testDef('test.pkg.orders_status', 'model.pkg.orders', 'status', [
          'open',
          'closed',
          'legacy',
        ]),
      ],
    );
    const head = manifest(
      [model('model.pkg.orders')],
      [testDef('test.pkg.orders_status', 'model.pkg.orders', 'status', ['closed', 'open'])],
    );

    const result = compareDbtTestThresholdDrift({ base, head });

    expect(result.findings).toEqual([]);
    expect(result.removedTests).toEqual([]);
    expect(result.severityChanges).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('preserves literal types and treats reordering and duplicate literals as equivalent', () => {
    const reordered = compareDbtTestThresholdDrift({
      base: manifest(
        [model('model.pkg.flags')],
        [testDef('test.pkg.flags_code', 'model.pkg.flags', 'code', [1, '1', true, null, 'open'])],
      ),
      head: manifest(
        [model('model.pkg.flags')],
        [
          testDef('test.pkg.flags_code', 'model.pkg.flags', 'code', [
            'open',
            null,
            '1',
            1,
            true,
            'open',
          ]),
        ],
      ),
    });
    expect(reordered.findings).toEqual([]);
    expect(reordered.diagnostics).toEqual([]);

    const retyped = compareDbtTestThresholdDrift({
      base: manifest(
        [model('model.pkg.flags')],
        [
          testDef('test.pkg.flags_code', 'model.pkg.flags', 'code', [1, true], {
            sourceRef: 'models/flags.yml',
          }),
        ],
      ),
      head: manifest(
        [model('model.pkg.flags')],
        [
          testDef('test.pkg.flags_code', 'model.pkg.flags', 'code', ['1', 'true'], {
            sourceRef: 'models/flags.yml',
          }),
        ],
      ),
    });
    expect(retyped.findings).toEqual([
      {
        code: 'new-accepted-values',
        testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
        modelId: 'model.pkg.flags',
        modelVersion: null,
        columnName: 'code',
        previousValueCount: 2,
        currentValueCount: 2,
        addedCount: 2,
        removedCount: 2,
        sourceRefs: ['models/flags.yml'],
        evidenceLevel: 'model_inferred',
        advisory: true,
      },
    ]);
  });

  it('keeps test removal and severity changes separate from newly admitted values', () => {
    const base = manifest(
      [model('model.pkg.orders')],
      [
        testDef('test.pkg.removed', 'model.pkg.orders', 'region', ['eu', 'us'], {
          severity: 'error',
          sourceRef: 'models/orders.yml',
        }),
        testDef('test.pkg.severity', 'model.pkg.orders', 'tier', ['free', 'pro'], {
          severity: 'error',
          sourceRef: 'models/orders.yml',
        }),
      ],
    );
    const head = manifest(
      [model('model.pkg.orders')],
      [
        testDef('test.pkg.severity', 'model.pkg.orders', 'tier', ['free', 'pro'], {
          severity: 'warn',
          sourceRef: 'models/orders.yml',
        }),
      ],
    );

    const result = compareDbtTestThresholdDrift({ base, head });

    expect(result.findings).toEqual([]);
    expect(result.removedTests).toEqual([
      {
        testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
        modelId: 'model.pkg.orders',
        modelVersion: null,
        columnName: 'region',
        previousValueCount: 2,
        sourceRefs: ['models/orders.yml'],
        evidenceLevel: 'model_inferred',
        advisory: true,
      },
    ]);
    expect(result.severityChanges).toEqual([
      {
        testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
        modelId: 'model.pkg.orders',
        modelVersion: null,
        columnName: 'tier',
        previousSeverity: 'error',
        currentSeverity: 'warn',
        sourceRefs: ['models/orders.yml'],
        evidenceLevel: 'model_inferred',
        advisory: true,
      },
    ]);
  });

  it('ignores unrelated non-accepted-values tests, removed models, and unretained columns', () => {
    const base = manifest(
      [
        model('model.pkg.orders', { version: 1, columns: ['status', 'old_col'] }),
        model('model.pkg.retired', { version: 1 }),
      ],
      [
        testDef('test.pkg.not_null', 'model.pkg.orders', 'status', undefined, { kind: 'not_null' }),
        testDef('test.pkg.old_col', 'model.pkg.orders', 'old_col', ['a']),
        testDef('test.pkg.retired_status', 'model.pkg.retired', 'status', ['a']),
        testDef('test.pkg.versioned', 'model.pkg.orders', 'status', ['a'], { modelVersion: 1 }),
      ],
    );
    const head = manifest(
      [model('model.pkg.orders', { version: 1, columns: ['status'] })],
      [
        testDef('test.pkg.not_null', 'model.pkg.orders', 'status', undefined, { kind: 'not_null' }),
        testDef('test.pkg.old_col', 'model.pkg.orders', 'old_col', ['a', 'b']),
        testDef('test.pkg.retired_status', 'model.pkg.retired', 'status', ['a', 'b']),
        testDef('test.pkg.versioned', 'model.pkg.orders', 'status', ['a'], { modelVersion: 1 }),
      ],
    );

    const result = compareDbtTestThresholdDrift({ base, head });

    expect(result.findings).toEqual([]);
    expect(result.removedTests).toEqual([]);
    expect(result.severityChanges).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps dynamic expressions, unmatched filters, ambiguous duplicates, and incomplete manifests uncertain', () => {
    const base = manifest(
      [model('model.pkg.orders')],
      [
        testDef('test.pkg.dynamic', 'model.pkg.orders', 'status', ["{{ var('statuses') }}"], {
          sourceRef: 'models/dynamic.yml',
        }),
        testDef('test.pkg.filter', 'model.pkg.orders', 'channel', ['web'], {
          where: 'deleted_at is null',
          sourceRef: 'models/filter.yml',
        }),
        testDef('test.pkg.dup', 'model.pkg.orders', 'currency', ['usd'], {
          sourceRef: 'models/dup-a.yml',
        }),
        testDef('test.pkg.dup', 'model.pkg.orders', 'currency', ['usd', 'eur'], {
          sourceRef: 'models/dup-b.yml',
        }),
        testDef('test.pkg.missing_vals', 'model.pkg.orders', 'kind', undefined, {
          sourceRef: 'models/missing.yml',
        }),
      ],
    );
    const head = manifest(
      [model('model.pkg.orders')],
      [
        testDef('test.pkg.dynamic', 'model.pkg.orders', 'status', ['web', 'api'], {
          sourceRef: 'models/dynamic.yml',
        }),
        testDef('test.pkg.filter', 'model.pkg.orders', 'channel', ['web', 'api'], {
          where: 'archived = false',
          sourceRef: 'models/filter.yml',
        }),
        testDef('test.pkg.dup', 'model.pkg.orders', 'currency', ['usd', 'gbp'], {
          sourceRef: 'models/dup-head.yml',
        }),
        testDef('test.pkg.missing_vals', 'model.pkg.orders', 'kind', ['a', 'b'], {
          sourceRef: 'models/missing.yml',
        }),
      ],
    );

    const result = compareDbtTestThresholdDrift({ base, head });
    expect(result.findings).toEqual([]);
    expect(result.removedTests).toEqual([]);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'dynamic-expression',
          side: 'base',
          testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
          field: 'values',
        }),
        expect.objectContaining({
          code: 'unmatched-filter',
          testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
        }),
        expect.objectContaining({
          code: 'ambiguous-duplicate',
          side: 'base',
          scope: 'test',
          testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
          duplicateCount: 2,
          sourceRefs: ['models/dup-a.yml', 'models/dup-b.yml'],
        }),
        expect.objectContaining({
          code: 'incomplete-test',
          side: 'base',
          testId: expect.stringMatching(/^dbt-test-[0-9a-f]{64}$/),
        }),
      ]),
    );
    expect(JSON.stringify(result)).not.toContain("var('statuses')");

    const incomplete = compareDbtTestThresholdDrift({
      base: manifest([model('model.pkg.orders')], [], false),
      head: manifest([model('model.pkg.orders')], []),
    });
    expect(incomplete.findings).toEqual([]);
    expect(incomplete.removedTests).toEqual([]);
    expect(incomplete.severityChanges).toEqual([]);
    expect(incomplete.evidenceLevel).toBe('model_inferred');
    expect(incomplete).not.toHaveProperty('advisory');
    expect(incomplete.diagnostics[0]).not.toHaveProperty('advisory');
    expect(incomplete.diagnostics).toEqual([
      {
        code: 'incomplete-manifest',
        side: 'base',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('produces identical output regardless of input ordering', () => {
    const modelA = model('model.pkg.a');
    const modelB = model('model.pkg.b');
    const testA1 = testDef('test.pkg.a', 'model.pkg.a', 'col', ['z', 'a'], { sourceRef: 'a.yml' });
    const testA2 = testDef('test.pkg.a', 'model.pkg.a', 'col', ['a', 'm', 'z'], {
      sourceRef: 'a.yml',
    });
    const testB1 = testDef('test.pkg.b', 'model.pkg.b', 'col', ['1', '2'], { sourceRef: 'b.yml' });
    const testB2 = testDef('test.pkg.b', 'model.pkg.b', 'col', ['3', '2', '1'], {
      sourceRef: 'b.yml',
    });

    const first = compareDbtTestThresholdDrift({
      base: manifest([modelA, modelB], [testA1, testB1]),
      head: manifest([modelA, modelB], [testA2, testB2]),
    });
    const second = compareDbtTestThresholdDrift({
      base: manifest([modelB, modelA], [testB1, testA1]),
      head: manifest([modelB, modelA], [testB2, testA2]),
    });

    expect(first).toEqual(second);
  });

  it('rejects malformed inputs and non-finite numeric literals', () => {
    expect(() =>
      compareDbtTestThresholdDrift({
        base: manifest([model('bad/../id')], []),
        head: manifest([], []),
      }),
    ).toThrow('invalid dbt test threshold drift input');

    expect(() =>
      compareDbtTestThresholdDrift({
        base: manifest(
          [model('model.pkg.a')],
          [testDef('test.pkg.a', 'model.pkg.a', 'col', [Number.NaN])],
        ),
        head: manifest([model('model.pkg.a')], [testDef('test.pkg.a', 'model.pkg.a', 'col', [1])]),
      }),
    ).toThrow('invalid dbt test threshold drift input');
  });
});
