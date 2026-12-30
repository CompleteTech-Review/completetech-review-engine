import { describe, expect, it } from 'vitest';
import {
  compareLoopProjectionWidth,
  MAX_ADDED_FIELDS_OUTPUT,
} from '../src/loop-projection-width.js';

type Selection =
  | { readonly kind: 'explicit'; readonly fields: readonly string[] }
  | { readonly kind: 'wildcard' }
  | { readonly kind: 'dynamic' };

const site = (
  functionIdentity: string,
  siteIdentity: string,
  dataSourceIdentity: string,
  selection: Selection,
  multiplicity: 'unknown' | 'single' | 'repeated' = 'repeated',
  line = 12,
  functionName = 'loadItems',
  file = 'src/items.ts',
) => ({
  functionIdentity,
  siteIdentity,
  dataSourceIdentity,
  functionName,
  file,
  line,
  multiplicity,
  selection,
});

const snapshot = (sites: ReturnType<typeof site>[], complete = true) => ({ complete, sites });

const inventory = (dataSourceIdentity: string, fields: readonly string[], complete = true) => ({
  dataSourceIdentity,
  complete,
  fields,
});

describe('loop projection width', () => {
  it('detects a repeated read widening from explicit fields to wildcard using complete schema', () => {
    const result = compareLoopProjectionWidth({
      before: snapshot([
        site(
          'fn-1',
          'query-1',
          'orders',
          { kind: 'explicit', fields: ['id', 'status'] },
          'repeated',
          12,
        ),
      ]),
      after: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'wildcard' }, 'repeated', 24)]),
      fieldInventories: [inventory('orders', ['id', 'status', 'payload', 'notes'])],
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'projection-widened',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          dataSourceIdentity: 'orders',
          functionName: 'loadItems',
          before: { file: 'src/items.ts', line: 12, fieldCount: 2 },
          after: { file: 'src/items.ts', line: 24, selectionKind: 'wildcard' },
          addedFields: ['notes', 'payload'],
          addedFieldCount: 2,
          addedFieldsTruncated: false,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('produces no widening diagnostic when wildcard has identical coverage to prior explicit select', () => {
    const result = compareLoopProjectionWidth({
      before: snapshot([
        site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id', 'status'] }),
      ]),
      after: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'wildcard' })]),
      fieldInventories: [inventory('orders', ['status', 'id'])],
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('treats renamed fields absent from the schema inventory as inconclusive rather than widened', () => {
    const result = compareLoopProjectionWidth({
      before: snapshot([
        site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id', 'old_name'] }),
      ]),
      after: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'wildcard' })]),
      fieldInventories: [inventory('orders', ['id', 'new_name'])],
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'unmatched-prior-field',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          dataSourceIdentity: 'orders',
        },
      ],
    });
  });

  it('does not flag explicit-to-explicit field renames as projection widening', () => {
    const result = compareLoopProjectionWidth({
      before: snapshot([
        site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id', 'old_name'] }),
      ]),
      after: snapshot([
        site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id', 'new_name'] }),
      ]),
      fieldInventories: [inventory('orders', ['id', 'old_name', 'new_name'])],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores single and unknown multiplicity reads even when switching to wildcard', () => {
    const result = compareLoopProjectionWidth({
      before: snapshot([
        site('fn-1', 'single-read', 'orders', { kind: 'explicit', fields: ['id'] }, 'single'),
        site('fn-2', 'unknown-read', 'orders', { kind: 'explicit', fields: ['id'] }, 'unknown'),
      ]),
      after: snapshot([
        site('fn-1', 'single-read', 'orders', { kind: 'wildcard' }, 'single'),
        site('fn-2', 'unknown-read', 'orders', { kind: 'wildcard' }, 'unknown'),
      ]),
      fieldInventories: [inventory('orders', ['id', 'payload'])],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps unknown dynamic selects distinct from confirmed widening', () => {
    const result = compareLoopProjectionWidth({
      before: snapshot([
        site('fn-1', 'q-dyn', 'orders', { kind: 'explicit', fields: ['id'] }),
        site(
          'fn-2',
          'q-wild',
          'orders',
          { kind: 'explicit', fields: ['id'] },
          'repeated',
          30,
          'loadOther',
        ),
      ]),
      after: snapshot([
        site('fn-1', 'q-dyn', 'orders', { kind: 'dynamic' }),
        site('fn-2', 'q-wild', 'orders', { kind: 'wildcard' }, 'repeated', 32, 'loadOther'),
      ]),
      fieldInventories: [inventory('orders', ['id', 'payload'])],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'unknown-dynamic-select',
        functionIdentity: 'fn-1',
        siteIdentity: 'q-dyn',
        dataSourceIdentity: 'orders',
      },
      {
        code: 'projection-widened',
        functionIdentity: 'fn-2',
        siteIdentity: 'q-wild',
        dataSourceIdentity: 'orders',
        functionName: 'loadOther',
        before: { file: 'src/items.ts', line: 30, fieldCount: 1 },
        after: { file: 'src/items.ts', line: 32, selectionKind: 'wildcard' },
        addedFields: ['payload'],
        addedFieldCount: 1,
        addedFieldsTruncated: false,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive when a repeated dynamic selection becomes a wildcard', () => {
    const result = compareLoopProjectionWidth({
      before: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'dynamic' })]),
      after: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'wildcard' })]),
      fieldInventories: [inventory('orders', ['id', 'payload'])],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'unknown-dynamic-select',
        functionIdentity: 'fn-1',
        siteIdentity: 'query-1',
        dataSourceIdentity: 'orders',
      },
    ]);
  });

  it('returns inconclusive when schema inventory is missing or incomplete', () => {
    const missingSchema = compareLoopProjectionWidth({
      before: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id'] })]),
      after: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'wildcard' })]),
      fieldInventories: [],
    });
    expect(missingSchema).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'missing-schema',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          dataSourceIdentity: 'orders',
        },
      ],
    });

    const incompleteSchema = compareLoopProjectionWidth({
      before: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id'] })]),
      after: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'wildcard' })]),
      fieldInventories: [inventory('orders', ['id', 'payload'], false)],
    });
    expect(incompleteSchema).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-schema',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          dataSourceIdentity: 'orders',
        },
      ],
    });
  });

  it('returns inconclusive without partial comparison when a snapshot is incomplete', () => {
    const result = compareLoopProjectionWidth({
      before: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id'] })]),
      after: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'wildcard' })], false),
      fieldInventories: [inventory('orders', ['id', 'payload'])],
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-snapshot' }],
    });
  });

  it('binds matches by function, site, and data source identities', () => {
    const result = compareLoopProjectionWidth({
      before: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id'] })]),
      after: snapshot([site('fn-1', 'query-1', 'invoices', { kind: 'wildcard' })]),
      fieldInventories: [
        inventory('orders', ['id', 'payload']),
        inventory('invoices', ['id', 'total']),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('bounds added field names in diagnostics while preserving total count', () => {
    const totalAdded = MAX_ADDED_FIELDS_OUTPUT + 10;
    const allFields = [
      'id',
      ...Array.from({ length: totalAdded }, (_, i) => `field_${String(i).padStart(3, '0')}`),
    ];
    const result = compareLoopProjectionWidth({
      before: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id'] })]),
      after: snapshot([site('fn-1', 'query-1', 'orders', { kind: 'wildcard' })]),
      fieldInventories: [inventory('orders', allFields)],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    const diagnostic = result.diagnostics[0];
    expect(diagnostic?.code).toBe('projection-widened');
    if (diagnostic?.code === 'projection-widened') {
      expect(diagnostic.addedFields).toHaveLength(MAX_ADDED_FIELDS_OUTPUT);
      expect(diagnostic.addedFieldCount).toBe(totalAdded);
      expect(diagnostic.addedFieldsTruncated).toBe(true);
      expect(diagnostic.addedFields[0]).toBe('field_000');
      expect(diagnostic.addedFields[MAX_ADDED_FIELDS_OUTPUT - 1]).toBe(
        `field_${String(MAX_ADDED_FIELDS_OUTPUT - 1).padStart(3, '0')}`,
      );
    }
  });

  it('rejects duplicate sites, duplicate field names, invalid paths, and unexpected selection fields', () => {
    const validSite = site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id'] });
    expect(() =>
      compareLoopProjectionWidth({
        before: snapshot([validSite, validSite]),
        after: snapshot([]),
        fieldInventories: [],
      }),
    ).toThrow();

    expect(() =>
      compareLoopProjectionWidth({
        before: snapshot([
          site('fn-1', 'query-1', 'orders', { kind: 'explicit', fields: ['id', 'id'] }),
        ]),
        after: snapshot([]),
        fieldInventories: [],
      }),
    ).toThrow();

    expect(() =>
      compareLoopProjectionWidth({
        before: snapshot([
          site(
            'fn-1',
            'query-1',
            'orders',
            { kind: 'explicit', fields: ['id'] },
            'repeated',
            1,
            'load',
            '../secret.ts',
          ),
        ]),
        after: snapshot([]),
        fieldInventories: [],
      }),
    ).toThrow();

    expect(() =>
      compareLoopProjectionWidth({
        before: snapshot([validSite]),
        after: snapshot([
          site('fn-1', 'query-1', 'orders', {
            kind: 'wildcard',
            fields: ['secret-value'],
          } as never),
        ]),
        fieldInventories: [inventory('orders', ['id', 'payload'])],
      }),
    ).toThrow();
  });
});
