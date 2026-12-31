import { describe, expect, it } from 'vitest';
import { compareDbtSourceColumnClassification as compare } from '../src/dbt-source-column-classification.js';

const source = (
  unique_id: string,
  package_name: string,
  columns: object[],
  inheritance: 'resolved' | 'unavailable' = 'resolved',
) => ({
  unique_id,
  package_name,
  inheritance,
  columns,
});
const column = (name: string, labels?: { id: string; origin: 'explicit' | 'inherited' }[]) => ({
  name,
  labels,
});
const inventory = (sources: object[], complete = true) => ({ complete, sources });
const edge = (
  source_id: string,
  source_column: string,
  model_id: string,
  model_column: string,
) => ({
  source_id,
  source_column,
  model_id,
  model_column,
});
const modelColumn = (model_id: string, column: string, labels?: string[]) => ({
  model_id,
  column,
  labels,
});
const run = (overrides: Record<string, unknown> = {}) =>
  compare({
    base: inventory([]),
    head: inventory([]),
    baseLineageComplete: true,
    headLineageComplete: true,
    baseLineage: [],
    headLineage: [],
    baseModelColumns: [],
    headModelColumns: [],
    ...overrides,
  } as never);

describe('dbt source column classification', () => {
  it('joins package-qualified sources and direct multi-consumer columns, preserving inherited and equivalent labels', () => {
    const left = 'source.alpha.crm.customers';
    const right = 'source.beta.crm.customers';
    const result = run({
      base: inventory([
        source(left, 'alpha', [
          column('email', [
            { id: 'pii', origin: 'inherited' },
            { id: 'finance', origin: 'explicit' },
          ]),
          column('stable', [{ id: 'retained', origin: 'explicit' }]),
        ]),
        source(right, 'beta', [column('email', [{ id: 'secret', origin: 'explicit' }])]),
      ]),
      head: inventory([
        source(left, 'alpha', [
          column('email', [{ id: 'pii', origin: 'explicit' }]),
          column('stable', [{ id: 'retained', origin: 'inherited' }]),
        ]),
        source(right, 'beta', [column('email', [])]),
      ]),
      baseLineage: [
        edge(left, 'email', 'model.alpha.a', 'email'),
        edge(left, 'email', 'model.alpha.b', 'contact_email'),
        edge(right, 'email', 'model.beta.a', 'email'),
      ],
      headLineage: [
        edge(left, 'email', 'model.alpha.a', 'email'),
        edge(left, 'email', 'model.alpha.b', 'contact_email'),
        edge(right, 'email', 'model.beta.a', 'email'),
      ],
      baseModelColumns: [
        modelColumn('model.alpha.a', 'email', ['pii', 'finance']),
        modelColumn('model.alpha.b', 'contact_email', ['pii']),
        modelColumn('model.beta.a', 'email', ['secret']),
      ],
      headModelColumns: [
        modelColumn('model.alpha.a', 'email', ['pii']),
        modelColumn('model.alpha.b', 'contact_email', ['pii']),
        modelColumn('model.beta.a', 'email', []),
      ],
    });
    expect(result.losses).toEqual([
      {
        sourceId: left,
        sourceColumn: 'email',
        label: 'finance',
        origin: 'explicit',
        consumers: [
          {
            modelId: 'model.alpha.a',
            modelColumn: 'email',
            downstreamClassification: 'not-retained',
          },
          {
            modelId: 'model.alpha.b',
            modelColumn: 'contact_email',
            downstreamClassification: 'not-retained',
          },
        ],
        evidenceLevel: 'model_inferred',
      },
      {
        sourceId: right,
        sourceColumn: 'email',
        label: 'secret',
        origin: 'explicit',
        consumers: [
          {
            modelId: 'model.beta.a',
            modelColumn: 'email',
            downstreamClassification: 'not-retained',
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('distinguishes a retained downstream label from source metadata loss', () => {
    const id = 'source.pkg.raw.events';
    const result = run({
      base: inventory([source(id, 'pkg', [column('actor', [{ id: 'pii', origin: 'inherited' }])])]),
      head: inventory([source(id, 'pkg', [column('actor', [])])]),
      baseLineage: [edge(id, 'actor', 'model.pkg.events', 'actor_id')],
      headLineage: [edge(id, 'actor', 'model.pkg.events', 'actor_id')],
      baseModelColumns: [modelColumn('model.pkg.events', 'actor_id', ['pii'])],
      headModelColumns: [modelColumn('model.pkg.events', 'actor_id', ['pii'])],
    });
    expect(result.losses[0]).toMatchObject({
      label: 'pii',
      origin: 'inherited',
      consumers: [{ downstreamClassification: 'retained' }],
    });
  });

  it('leaves incomplete inventories, unavailable inheritance and incomplete lineage unknown', () => {
    const id = 'source.pkg.raw.events';
    expect(
      run({
        base: inventory([
          source(id, 'pkg', [column('actor', [{ id: 'pii', origin: 'explicit' }])]),
        ]),
        head: inventory([source(id, 'pkg', [column('actor', [])])], false),
      }),
    ).toMatchObject({ losses: [], diagnostics: [{ code: 'incomplete-head-inventory' }] });
    expect(
      run({
        base: inventory([source(id, 'pkg', [column('actor')], 'unavailable')]),
        head: inventory([source(id, 'pkg', [column('actor')], 'unavailable')]),
      }),
    ).toMatchObject({
      losses: [],
      diagnostics: [{ code: 'inheritance-unavailable', sourceId: id }],
    });
    expect(
      run({
        base: inventory([
          source(id, 'pkg', [column('actor', [{ id: 'pii', origin: 'explicit' }])]),
        ]),
        head: inventory([source(id, 'pkg', [column('actor', [])])]),
        baseLineageComplete: false,
        baseLineage: [edge(id, 'actor', 'model.pkg.events', 'actor_id')],
      }),
    ).toMatchObject({
      losses: [],
      diagnostics: [{ code: 'incomplete-base-lineage' }],
    });
  });

  it('does not turn removed sources or missing columns into retained-column losses', () => {
    const removed = 'source.pkg.raw.gone';
    const retained = 'source.pkg.raw.kept';
    const result = run({
      base: inventory([
        source(removed, 'pkg', [column('x', [{ id: 'pii', origin: 'explicit' }])]),
        source(retained, 'pkg', [column('x', [{ id: 'secret', origin: 'explicit' }])]),
      ]),
      head: inventory([source(retained, 'pkg', [])]),
      baseLineage: [
        edge(removed, 'x', 'model.pkg.m', 'x'),
        edge(retained, 'x', 'model.pkg.m', 'x'),
      ],
      headLineage: [],
    });
    expect(result.losses).toEqual([]);
    expect(result.diagnostics).toContainEqual({ code: 'removed-source', sourceId: removed });
    expect(result.diagnostics).toContainEqual({
      code: 'missing-source-column',
      sourceId: retained,
      column: 'x',
    });
  });

  it('bounds input and rejects duplicate identities and invalid qualified source packages', () => {
    expect(() =>
      run({ base: inventory(Array(5001).fill(source('source.pkg.t', 'pkg', []))) }),
    ).toThrow();
    expect(() => run({ base: inventory([source('source.other.t', 'pkg', [])]) })).toThrow();
    const id = 'source.pkg.raw.events';
    expect(() =>
      run({
        base: inventory([source(id, 'pkg', [])]),
        baseLineage: [edge(id, 'x', 'model.pkg.m', 'x'), edge(id, 'x', 'model.pkg.m', 'x')],
      }),
    ).toThrow();
  });
});
