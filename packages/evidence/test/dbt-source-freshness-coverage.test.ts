import { describe, expect, it } from 'vitest';
import { compareDbtSourceFreshnessCoverage } from '../src/dbt-source-freshness-coverage.js';

const threshold = (count: number) => ({ count, period: 'hour' as const });
const model = (unique_id: string, nodes?: string[]) => ({
  unique_id,
  resource_type: 'model',
  ...(nodes === undefined ? {} : { depends_on: { nodes } }),
});
const source = (unique_id: string, freshness: unknown) => ({ unique_id, freshness });
const manifest = (nodes: unknown[], sources: unknown[]) => ({ nodes, sources });
const compare = (base: unknown, head: unknown) =>
  compareDbtSourceFreshnessCoverage({ base: base as never, head: head as never });
const active = (id: string) => source(id, { warn_after: threshold(1), error_after: threshold(2) });
const off = (id: string) => source(id, null);

describe('dbt source freshness coverage loss', () => {
  it('reports one shortest deterministic witness for a retained diamond relationship', () => {
    const base = manifest(
      [
        model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['source.pkg.raw.orders']),
        model('model.pkg.right', ['source.pkg.raw.orders']),
      ],
      [active('source.pkg.raw.orders')],
    );
    const head = manifest(
      [
        model('model.pkg.root', ['model.pkg.right', 'model.pkg.left']),
        model('model.pkg.left', ['source.pkg.raw.orders']),
        model('model.pkg.right', ['source.pkg.raw.orders']),
      ],
      [off('source.pkg.raw.orders')],
    );
    const result = compare(base, head);
    expect(result.findings).toEqual([
      {
        model_id: 'model.pkg.left',
        source_id: 'source.pkg.raw.orders',
        node_ids: ['model.pkg.left', 'source.pkg.raw.orders'],
        evidenceLevel: 'model_inferred',
      },
      {
        model_id: 'model.pkg.right',
        source_id: 'source.pkg.raw.orders',
        node_ids: ['model.pkg.right', 'source.pkg.raw.orders'],
        evidenceLevel: 'model_inferred',
      },
      {
        model_id: 'model.pkg.root',
        source_id: 'source.pkg.raw.orders',
        node_ids: ['model.pkg.root', 'model.pkg.left', 'source.pkg.raw.orders'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('omits a relationship whose dependency was removed', () => {
    expect(
      compare(
        manifest([model('model.pkg.keep', ['source.pkg.raw.orders'])], [active('source.pkg.raw.orders')]),
        manifest([model('model.pkg.keep', [])], [off('source.pkg.raw.orders')]),
      ).findings,
    ).toEqual([]);
  });

  it('keeps sources independent and does not report while another threshold still monitors the source', () => {
    const ids = ['source.pkg.raw.orders', 'source.pkg.raw.users'];
    const nodes = [model('model.pkg.orders', [ids[0]!]), model('model.pkg.users', [ids[1]!])];
    const result = compare(
      manifest(nodes, [active(ids[0]!), active(ids[1]!)]),
      manifest(nodes, [off(ids[0]!), source(ids[1]!, { warn_after: null, error_after: threshold(4) })]),
    );
    expect(result.findings.map(({ model_id, source_id }) => [model_id, source_id])).toEqual([
      ['model.pkg.orders', ids[0]],
    ]);
  });

  it('does not report a threshold adjustment while configured coverage continues', () => {
    expect(
      compare(
        manifest([model('model.pkg.keep', ['source.pkg.raw.orders'])], [active('source.pkg.raw.orders')]),
        manifest(
          [model('model.pkg.keep', ['source.pkg.raw.orders'])],
          [source('source.pkg.raw.orders', { warn_after: null, error_after: threshold(5) })],
        ),
      ).findings,
    ).toEqual([]);
  });

  it('omits models with incomplete lineage and unavailable freshness', () => {
    const result = compare(
      manifest([model('model.pkg.keep', undefined)], [active('source.pkg.raw.orders')]),
      manifest([model('model.pkg.keep', ['source.pkg.raw.orders'])], [off('source.pkg.raw.orders')]),
    );
    expect(result.findings).toEqual([]);
    expect(() =>
      compare(
        manifest([model('model.pkg.keep', ['source.pkg.raw.orders'])], [active('source.pkg.raw.orders')]),
        manifest([model('model.pkg.keep', ['source.pkg.raw.orders'])], [source('source.pkg.raw.orders', undefined)]),
      ),
    ).not.toThrow();
    expect(
      compare(
        manifest([model('model.pkg.keep', ['source.pkg.raw.orders'])], [active('source.pkg.raw.orders')]),
        manifest([model('model.pkg.keep', ['source.pkg.raw.orders'])], [source('source.pkg.raw.orders', undefined)]),
      ).findings,
    ).toEqual([]);
  });

  it('is invariant to input order', () => {
    const baseNodes = [model('model.pkg.root', ['model.pkg.z', 'model.pkg.a']), model('model.pkg.z', ['source.pkg.raw.orders']), model('model.pkg.a', ['source.pkg.raw.orders'])];
    const headNodes = [...baseNodes].reverse();
    const forward = compare(manifest(baseNodes, [active('source.pkg.raw.orders')]), manifest(baseNodes, [off('source.pkg.raw.orders')]));
    const reordered = compare(manifest([...baseNodes].reverse(), [active('source.pkg.raw.orders')]), manifest(headNodes, [off('source.pkg.raw.orders')]));
    expect(reordered).toEqual(forward);
  });

  it('rejects ambiguous duplicate identities and oversized inventories', () => {
    expect(() =>
      compare(
        manifest([model('model.pkg.keep', ['source.pkg.raw.orders'])], [active('source.pkg.raw.orders')]),
        manifest([model('model.pkg.keep', ['source.pkg.raw.orders'])], [off('source.pkg.raw.orders'), off('source.pkg.raw.orders')]),
      ),
    ).toThrow('duplicate dbt source unique_id');
    expect(() => compare(manifest([], Array.from({ length: 5001 }, (_, i) => active(`source.pkg.raw.t${i}`))), manifest([], []))).toThrow('source limit exceeded');
  });
});
