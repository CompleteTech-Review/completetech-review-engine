import { describe, expect, it } from 'vitest';
import { compareDbtModelClassificationLoss } from '../src/dbt-model-classification-loss.js';

const model = (
  unique_id: string,
  package_name: string,
  name: string,
  options: {
    alias?: string;
    classification?: { complete: boolean; labels: string[] };
    columns?: Record<string, string[]>;
  } = {},
) => ({
  unique_id,
  package_name,
  name,
  alias: options.alias ?? name,
  classification: options.classification ?? { complete: true, labels: [] },
  columns: options.columns ?? {},
});
const compare = (before: object[], after: object[]) =>
  compareDbtModelClassificationLoss({ before, after } as never);

describe('dbt model classification loss', () => {
  it('detects only known label loss for retained exact identities with unchanged columns', () => {
    const result = compare(
      [
        model('model.pkg.customer', 'pkg', 'customer', {
          classification: { complete: true, labels: ['pii', 'finance'] },
          columns: { email: ['pii'] },
        }),
      ],
      [
        model('model.pkg.customer', 'pkg', 'customer', {
          alias: 'customer_v2',
          classification: { complete: true, labels: ['finance'] },
          columns: { email: ['pii'] },
        }),
      ],
    );
    expect(result.losses).toEqual([
      {
        modelId: 'model.pkg.customer',
        packageName: 'pkg',
        name: 'customer',
        beforeAlias: 'customer',
        afterAlias: 'customer_v2',
        lostLabels: ['pii'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.replacements).toEqual([]);
  });

  it('preserves package scope, emits replacements separately, and ignores label order', () => {
    const result = compare(
      [
        model('model.one.shared', 'one', 'shared', {
          classification: { complete: true, labels: ['pii', 'finance'] },
        }),
        model('model.two.shared', 'two', 'shared', {
          classification: { complete: true, labels: ['secret'] },
        }),
      ],
      [
        model('model.one.shared', 'one', 'shared', {
          classification: { complete: true, labels: ['finance', 'pii'] },
        }),
        model('model.two.shared', 'two', 'shared', {
          classification: { complete: true, labels: ['public'] },
        }),
      ],
    );
    expect(result.losses).toEqual([
      {
        modelId: 'model.two.shared',
        packageName: 'two',
        name: 'shared',
        beforeAlias: 'shared',
        afterAlias: 'shared',
        lostLabels: ['secret'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.replacements).toEqual([
      {
        modelId: 'model.two.shared',
        packageName: 'two',
        name: 'shared',
        beforeAlias: 'shared',
        afterAlias: 'shared',
        labels: ['public'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports unknown classification extraction and skips changed column annotations', () => {
    const result = compare(
      [
        model('model.pkg.m', 'pkg', 'm', {
          classification: { complete: true, labels: ['pii'] },
          columns: { email: ['pii'] },
        }),
      ],
      [
        model('model.pkg.m', 'pkg', 'm', {
          classification: { complete: false, labels: [] },
          columns: { email: [] },
        }),
      ],
    );
    expect(result.losses).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'unknown-classification-metadata', modelId: 'model.pkg.m' },
      { code: 'column-annotations-changed', modelId: 'model.pkg.m' },
    ]);
  });

  it('does not report removed models and rejects duplicate identities', () => {
    expect(compare([model('model.pkg.gone', 'pkg', 'gone')], []).diagnostics).toEqual([
      {
        code: 'removed-model',
        modelId: 'model.pkg.gone',
        packageName: 'pkg',
        name: 'gone',
        alias: 'gone',
      },
    ]);
    expect(() =>
      compare([model('model.pkg.m', 'pkg', 'm'), model('model.pkg.m', 'pkg', 'm')], []),
    ).toThrow();
    expect(() =>
      compare([], [model('model.pkg.m', 'pkg', 'm'), model('model.pkg.m', 'pkg', 'm')]),
    ).toThrow();
  });

  it('bounds inputs and rejects malformed normalized metadata', () => {
    expect(() => compare(Array(5001).fill(model('model.pkg.m', 'pkg', 'm')), [])).toThrow();
    expect(() => compare([model('bad id', 'pkg', 'm')], [])).toThrow();
  });
});
