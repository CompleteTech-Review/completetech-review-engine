import { describe, expect, it } from 'vitest';
import { compareDbtModelAccessRegressions } from '../src/dbt-model-access-regressions.js';

const model = (
  uniqueId: string,
  projectId: string,
  access: 'public' | 'protected' | 'private',
  groupName?: string,
) => ({ unique_id: uniqueId, project_id: projectId, access, group_name: groupName });
const edge = (consumerId: string, targetId: string, file = 'models/report.sql', line = 3) => ({
  consumer_id: consumerId,
  target_id: targetId,
  source: { file, line },
});
const compare = (before: object, after: object) =>
  compareDbtModelAccessRegressions({ before, after } as never);

describe('dbt model access regressions', () => {
  it('reports a surviving out-of-group consumer when a target becomes private', () => {
    const result = compare(
      {
        models: [
          model('model.sales.customer', 'sales', 'public'),
          model('model.ops.report', 'ops', 'public'),
        ],
        edges: [edge('model.ops.report', 'model.sales.customer', 'models/ops/report.sql', 8)],
      },
      {
        models: [
          model('model.sales.customer', 'sales', 'private', 'finance'),
          model('model.ops.report', 'ops', 'public'),
        ],
        edges: [edge('model.ops.report', 'model.sales.customer', 'models/ops/report.sql', 8)],
      },
    );
    expect(result.findings).toEqual([
      {
        code: 'private-access-regression',
        consumerId: 'model.ops.report',
        targetId: 'model.sales.customer',
        targetProjectId: 'sales',
        targetGroupName: 'finance',
        source: { file: 'models/ops/report.sql', line: 8 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('uses project-scoped groups and permits simultaneous target and consumer group moves', () => {
    const result = compare(
      {
        models: [
          model('model.p.customer', 'p', 'public'),
          model('model.p.report', 'p', 'public'),
          model('model.q.other', 'q', 'public'),
        ],
        edges: [
          edge('model.p.report', 'model.p.customer'),
          edge('model.q.other', 'model.p.customer'),
        ],
      },
      {
        models: [
          model('model.p.customer', 'p', 'private', 'shared'),
          model('model.p.report', 'p', 'private', 'shared'),
          model('model.q.other', 'q', 'private', 'shared'),
        ],
        edges: [
          edge('model.p.report', 'model.p.customer'),
          edge('model.q.other', 'model.p.customer'),
        ],
      },
    );
    expect(result.findings.map(({ consumerId }) => consumerId)).toEqual(['model.q.other']);
  });

  it('ignores removed edges and reports each surviving consumer independently', () => {
    const before = {
      models: [
        model('model.p.target', 'p', 'public'),
        model('model.x.one', 'x', 'public'),
        model('model.y.two', 'y', 'public'),
      ],
      edges: [
        edge('model.x.one', 'model.p.target'),
        edge('model.y.two', 'model.p.target'),
        edge('model.x.one', 'model.p.gone'),
      ],
    };
    const after = {
      models: [
        model('model.p.target', 'p', 'private', 'g'),
        model('model.x.one', 'x', 'public'),
        model('model.y.two', 'y', 'public'),
      ],
      edges: [edge('model.x.one', 'model.p.target'), edge('model.y.two', 'model.p.target')],
    };
    expect(compare(before, after).findings.map(({ consumerId }) => consumerId)).toEqual([
      'model.x.one',
      'model.y.two',
    ]);
  });

  it('does not report access-preserving transitions and excludes package configuration assumptions', () => {
    const result = compare(
      {
        models: [model('model.p.t', 'p', 'protected'), model('model.p.c', 'p', 'protected')],
        edges: [edge('model.p.c', 'model.p.t')],
      },
      {
        models: [
          model('model.p.t', 'p', 'private', 'new'),
          model('model.p.c', 'p', 'private', 'new'),
        ],
        edges: [edge('model.p.c', 'model.p.t')],
      },
    );
    expect(result.findings).toEqual([]);
  });

  it('diagnoses unresolved groups and missing model references without guessing', () => {
    const result = compare(
      {
        models: [model('model.p.t', 'p', 'public'), model('model.x.c', 'x', 'public')],
        edges: [edge('model.x.c', 'model.p.t')],
      },
      {
        models: [model('model.p.t', 'p', 'private'), model('model.x.c', 'x', 'public')],
        edges: [edge('model.x.c', 'model.p.t'), edge('model.missing.c', 'model.p.t')],
      },
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(['unresolved-private-group']);
    const missing = compare(
      {
        models: [model('model.p.t', 'p', 'public')],
        edges: [edge('model.missing.c', 'model.p.t')],
      },
      {
        models: [model('model.p.t', 'p', 'private', 'g')],
        edges: [edge('model.missing.c', 'model.p.t')],
      },
    );
    expect(missing.diagnostics.map(({ code }) => code)).toEqual([
      'unresolved-model-reference',
      'unresolved-model-reference',
    ]);
  });

  it('sorts output deterministically and rejects malformed, duplicate, and oversized input', () => {
    const input = {
      models: [
        model('model.p.t', 'p', 'public'),
        model('model.x.b', 'x', 'public'),
        model('model.y.a', 'y', 'public'),
      ],
      edges: [edge('model.y.a', 'model.p.t'), edge('model.x.b', 'model.p.t')],
    };
    const after = {
      ...input,
      models: [model('model.p.t', 'p', 'private', 'g'), ...input.models.slice(1)],
    };
    expect(compare(input, after).findings.map(({ consumerId }) => consumerId)).toEqual([
      'model.x.b',
      'model.y.a',
    ]);
    expect(() =>
      compare(input, { ...after, models: [after.models[0], after.models[0]] }),
    ).toThrow();
    expect(() => compare(input, { ...after, edges: [edge('bad id', 'model.p.t')] })).toThrow();
    expect(() =>
      compare(input, { ...after, models: Array(5001).fill(model('model.p.t', 'p', 'public')) }),
    ).toThrow();
  });
});
