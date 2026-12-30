import { describe, expect, it } from 'vitest';
import { compareDbtDisabledModels } from '../src/dbt-disabled-models.js';

const model = (unique_id: string, enabled = true, nodes?: string[]) => ({
  unique_id,
  resource_type: 'model',
  enabled,
  ...(nodes === undefined ? {} : { depends_on: { nodes } }),
});
const inventory = (nodes: unknown[], project_id = 'project.shop', target_id = 'target.prod') => ({
  project_id,
  target_id,
  nodes,
});
const compare = (base: unknown, head: unknown) =>
  compareDbtDisabledModels({ base: base as never, head: head as never });

describe('dbt disabled model comparison', () => {
  it('finds explicit disablement and its directly dependent enabled models in stable order', () => {
    const transition = compare(
      inventory([
        model('model.shop.disabled'),
        model('model.shop.a-consumer'),
        model('model.shop.z-consumer'),
      ]),
      inventory([
        model('model.shop.disabled', false, []),
        model('model.shop.z-consumer', true, ['model.shop.disabled']),
        model('model.shop.a-consumer', true, ['model.shop.disabled']),
      ]),
    );
    expect(transition.disabledModels).toEqual([
      {
        model_id: 'model.shop.disabled',
        dependent_model_ids: ['model.shop.a-consumer', 'model.shop.z-consumer'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(transition.diagnostics).toEqual([]);
  });

  it('does not report unchanged disabled models and keeps missing models separate', () => {
    const result = compare(
      inventory([model('model.shop.off', false), model('model.shop.gone')]),
      inventory([model('model.shop.off', false, [])]),
    );
    expect(result.disabledModels).toEqual([]);
    expect(result.missingModelIds).toEqual(['model.shop.gone']);
  });

  it('rejects contradictory duplicate records and mismatched contexts', () => {
    expect(() =>
      compare(
        inventory([model('model.shop.x'), model('model.shop.x', false)]),
        inventory([model('model.shop.x', false, [])]),
      ),
    ).toThrow('invalid dbt disabled-model input');
    expect(() =>
      compare(
        inventory([model('model.shop.x')]),
        inventory([{ ...model('model.shop.x', false, []), resource_type: 'seed' }]),
      ),
    ).toThrow('invalid dbt disabled-model input');
    expect(() =>
      compare(
        inventory([model('model.shop.x')]),
        inventory([model('model.shop.x', false, [])], 'project.other'),
      ),
    ).toThrow('dbt inventories must share project and target context');
    expect(() =>
      compare(
        inventory([model('model.shop.x')]),
        inventory([model('model.shop.x', false, [])], 'project.shop', 'target.dev'),
      ),
    ).toThrow('dbt inventories must share project and target context');
  });

  it('does not claim a complete consumer list when dependency data is incomplete', () => {
    const result = compare(
      inventory([model('model.shop.off')]),
      inventory([
        model('model.shop.off', false),
        model('model.shop.consumer', true, ['model.shop.off']),
        model('model.shop.unknown'),
      ]),
    );
    expect(result.disabledModels[0]?.dependent_model_ids).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'incomplete-dependency-data' }]);
  });

  it('rejects invalid enabled values and malformed references', () => {
    expect(() =>
      compare(inventory([{ ...model('model.shop.x'), enabled: 'false' }]), inventory([])),
    ).toThrow('invalid dbt disabled-model input');
    expect(() =>
      compare(
        inventory([model('model.shop.x')]),
        inventory([model('model.shop.x', false, ['bad id'])]),
      ),
    ).toThrow('invalid dbt disabled-model input');
  });
});
