import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalWatermark } from '../src/dbt-incremental-watermark.js';

const ref = (
  columnName: string,
  resolvedModelId: string,
  relation: 'source' | 'existing_target' = 'source',
  file = 'models/orders.sql',
  line = 4,
) => ({
  columnName,
  resolvedModelId,
  relation,
  trust: 'trusted-normalized' as const,
  location: { file, line, column: 8 },
});
const model = (
  uniqueId: string,
  projectedColumns: string[],
  watermarkReferences = [ref('updated_at', uniqueId)],
  materialization = 'incremental',
  watermarkReferencesComplete = true,
  columnsComplete = true,
) => ({
  uniqueId,
  materialization,
  projectedColumns,
  columnsComplete,
  watermarkReferences,
  watermarkReferencesComplete,
});
const inventory = (models: ReturnType<typeof model>[], complete = true) => ({ complete, models });
const compare = (before: object, after: object) =>
  compareDbtIncrementalWatermark({ before: before as never, after: after as never });

describe('dbt incremental watermark', () => {
  it('reports a previously resolvable self-reference lost after a removal or rename', () => {
    const id = 'model.pkg.orders';
    const result = compare(
      inventory([model(id, ['id', 'updated_at'])]),
      inventory([model(id, ['id', 'modified_at'])]),
    );
    expect(result.findings).toEqual([
      {
        modelId: id,
        columnName: 'updated_at',
        location: { file: 'models/orders.sql', line: 4, column: 8 },
        loss: 'projected-column-removed',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.validatorVersion).toBe('1.0.0');
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('keeps model identity exact when neighboring models project the same name', () => {
    const first = 'model.pkg.first';
    const second = 'model.other.second';
    const result = compare(
      inventory([model(first, ['updated_at']), model(second, ['updated_at'])]),
      inventory([model(first, []), model(second, ['updated_at'])]),
    );
    expect(result.findings.map(({ modelId }) => modelId)).toEqual([first]);
  });

  it('checks each declared watermark component and sorts results deterministically', () => {
    const id = 'model.pkg.composite';
    const result = compare(
      inventory([
        model(id, ['tenant_id', 'updated_at'], [ref('updated_at', id), ref('tenant_id', id)]),
      ]),
      inventory([model(id, ['tenant_id'], [ref('updated_at', id), ref('tenant_id', id)])]),
    );
    expect(result.findings.map(({ columnName }) => columnName)).toEqual(['updated_at']);
  });

  it('does not treat source-side and existing-target reads as interchangeable', () => {
    const id = 'model.pkg.orders';
    const targetRead = ref('updated_at', id, 'existing_target');
    const sourceRead = ref('updated_at', id, 'source');
    const result = compare(
      inventory([model(id, ['updated_at'], [targetRead, sourceRead])]),
      inventory([model(id, [], [targetRead, sourceRead])]),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.location).toEqual(sourceRead.location);
  });

  it('ignores models that are no longer incremental or were not retained', () => {
    const id = 'model.pkg.orders';
    const before = inventory([model(id, ['updated_at'])]);
    expect(compare(before, inventory([model(id, [], undefined, 'table')])).findings).toEqual([]);
    expect(compare(before, inventory([])).findings).toEqual([]);
  });

  it('withholds findings for dynamic projections and incomplete inventories', () => {
    const id = 'model.pkg.orders';
    const before = inventory([model(id, ['updated_at'])]);
    const dynamic = compare(
      before,
      inventory([model(id, [], undefined, 'incremental', true, false)]),
    );
    expect(dynamic.findings).toEqual([]);
    expect(dynamic.diagnostics).toContainEqual({
      code: 'incomplete-column-inventory',
      modelId: id,
      side: 'after',
    });
    const incomplete = compare(before, inventory([model(id, [])], false));
    expect(incomplete.findings).toEqual([]);
    expect(incomplete.diagnostics).toEqual([{ code: 'incomplete-inventory', side: 'after' }]);
  });

  it('requires trusted normalized references and complete watermark metadata', () => {
    const id = 'model.pkg.orders';
    const unknown = { ...ref('updated_at', id), trust: 'untrusted' };
    const result = compare(
      inventory([model(id, ['updated_at'])]),
      inventory([model(id, [], [unknown as never])]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      code: 'untrusted-watermark-reference',
      modelId: id,
      side: 'after',
    });
    const missing = compare(
      inventory([model(id, ['updated_at'])]),
      inventory([model(id, [], undefined, 'incremental', false)]),
    );
    expect(missing.findings).toEqual([]);
    expect(missing.diagnostics).toContainEqual({
      code: 'incomplete-watermark-references',
      modelId: id,
      side: 'after',
    });
  });

  it('rejects contradictory or oversized normalized input', () => {
    const id = 'model.pkg.orders';
    expect(() => compare(inventory([model(id, ['id', 'id'])]), inventory([]))).toThrow();
    expect(() =>
      compare(inventory([model(id, ['updated_at'], [ref('x', 'model.pkg.other')])]), inventory([])),
    ).not.toThrow();
    expect(() =>
      compare(
        inventory([
          model(
            id,
            ['updated_at'],
            [
              {
                ...ref('updated_at', id),
                location: { file: 'models/orders.sql', line: 0, column: 8 },
              },
            ],
          ),
        ]),
        inventory([]),
      ),
    ).toThrow();
  });
});
