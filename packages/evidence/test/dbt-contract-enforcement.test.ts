import { describe, expect, it } from 'vitest';
import { compareDbtContractEnforcement } from '../src/dbt-contract-enforcement.js';

const model = (
  unique_id: string,
  options: {
    name?: string;
    enabled?: boolean;
    enforced?: boolean;
    columns?: { name: string; data_type?: string }[];
  } = {},
) => ({
  unique_id,
  name: options.name ?? unique_id.split('.').at(-1),
  resource_type: 'model',
  enabled: options.enabled ?? true,
  ...(options.enforced === undefined ? {} : { contract: { enforced: options.enforced } }),
  ...(options.columns === undefined ? {} : { columns: options.columns }),
});
const inventory = (nodes: unknown[], complete = true) => ({
  project_id: 'project.shop',
  target_id: 'target.prod',
  complete,
  nodes,
});
const compare = (base: unknown, head: unknown) =>
  compareDbtContractEnforcement({ base: base as never, head: head as never });

describe('dbt contract enforcement comparison', () => {
  it('matches renamed display names by unique_id and detects enforcement loss', () => {
    const result = compare(
      inventory([model('model.alpha.orders', { name: 'orders', enforced: true, columns: [] })]),
      inventory([
        model('model.alpha.orders', { name: 'renamed display', enforced: false, columns: [] }),
      ]),
    );
    expect(result.regressions).toEqual([
      { model_id: 'model.alpha.orders', kind: 'enforcement-lost', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('keeps equal model names in different packages independent', () => {
    const result = compare(
      inventory([
        model('model.alpha.orders', { enforced: true, columns: [] }),
        model('model.beta.orders', { enforced: true, columns: [] }),
      ]),
      inventory([
        model('model.alpha.orders', { enforced: true, columns: [] }),
        model('model.beta.orders', { enforced: false, columns: [] }),
      ]),
    );
    expect(result.regressions.map((regression) => regression.model_id)).toEqual([
      'model.beta.orders',
    ]);
  });

  it('compares caller-resolved inherited enforcement and reports unavailable settings separately', () => {
    const result = compare(
      inventory([
        model('model.shop.inherited', { enforced: true, columns: [] }),
        model('model.shop.unknown', { columns: [] }),
      ]),
      inventory([
        model('model.shop.inherited', { enforced: false, columns: [] }),
        model('model.shop.unknown', { columns: [] }),
      ]),
    );
    expect(result.regressions.map(({ model_id }) => model_id)).toEqual(['model.shop.inherited']);
    expect(result.unavailableModelIds).toEqual(['model.shop.unknown']);
  });

  it('reports missing type coverage only when the previously typed field remains present', () => {
    const result = compare(
      inventory([
        model('model.shop.x', {
          enforced: true,
          columns: [
            { name: 'amount', data_type: ' NUMERIC ( 12, 2 ) ' },
            { name: 'label', data_type: 'TEXT' },
          ],
        }),
      ]),
      inventory([
        model('model.shop.x', {
          enforced: true,
          columns: [{ name: 'amount' }, { name: 'label', data_type: 'text' }],
        }),
      ]),
    );
    expect(result.regressions).toEqual([
      {
        model_id: 'model.shop.x',
        kind: 'column-type-coverage-lost',
        column_name: 'amount',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('normalizes reordered columns and type spelling without reporting a regression', () => {
    const result = compare(
      inventory([
        model('model.shop.x', {
          enforced: true,
          columns: [
            { name: ' Amount ', data_type: ' NUMERIC ( 12, 2 ) ' },
            { name: 'label', data_type: 'TEXT' },
          ],
        }),
      ]),
      inventory([
        model('model.shop.x', {
          enforced: true,
          columns: [
            { name: 'LABEL', data_type: ' text ' },
            { name: 'amount', data_type: 'numeric ( 8, 2 )' },
          ],
        }),
      ]),
    );
    expect(result.regressions).toEqual([]);
  });

  it('keeps missing column metadata separate from confirmed regressions', () => {
    const result = compare(
      inventory([
        model('model.shop.x', {
          enforced: true,
          columns: [{ name: 'amount', data_type: 'numeric' }],
        }),
      ]),
      inventory([model('model.shop.x', { enforced: true })]),
    );
    expect(result.regressions).toEqual([]);
    expect(result.incompleteModelIds).toEqual(['model.shop.x']);
  });

  it('separates disabled models and incomplete inventories from confirmed regressions', () => {
    const result = compare(
      inventory(
        [
          model('model.shop.disabled', { enforced: true, columns: [] }),
          model('model.shop.changed', { enforced: true, columns: [] }),
        ],
        false,
      ),
      inventory(
        [
          model('model.shop.disabled', { enabled: false, enforced: false, columns: [] }),
          model('model.shop.changed', { enforced: false, columns: [] }),
        ],
        false,
      ),
    );
    expect(result.disabledModelIds).toEqual(['model.shop.disabled']);
    expect(result.regressions.map(({ model_id }) => model_id)).toEqual(['model.shop.changed']);
    expect(result.diagnostics).toEqual([{ code: 'incomplete-inventory' }]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('bounds inventory and column traversal and rejects duplicate normalized column names', () => {
    expect(() =>
      compare(
        inventory([model('model.shop.x', { enforced: true, columns: [] })]),
        inventory([
          model('model.shop.x', { enforced: true, columns: [{ name: ' A ' }, { name: 'a' }] }),
        ]),
      ),
    ).toThrow('invalid dbt contract-enforcement input');
    expect(() =>
      compare(inventory(Array(5001).fill(model('model.shop.x'))), inventory([])),
    ).toThrow('invalid dbt contract-enforcement input');
    expect(() =>
      compare(
        inventory([model('model.shop.x', { enforced: true, columns: [] })]),
        inventory([
          model('model.shop.x', {
            enforced: true,
            columns: Array.from({ length: 1001 }, (_, index) => ({ name: `field_${index}` })),
          }),
        ]),
      ),
    ).toThrow('invalid dbt contract-enforcement input');
  });
});
