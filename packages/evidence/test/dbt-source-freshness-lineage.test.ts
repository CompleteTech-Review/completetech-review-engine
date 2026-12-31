import { describe, expect, it } from 'vitest';
import { projectDbtSourceFreshnessLineage } from '../src/dbt-source-freshness-lineage.js';

const threshold = { count: 1, period: 'hour' } as const;
const model = (id: string, deps: string[] = []) => ({
  unique_id: id,
  resource_type: 'model',
  depends_on: { nodes: deps },
});
const src = (id: string) => ({ unique_id: id });
const fresh = (ids: string[], filter: unknown = { state: 'absent' }) => ({
  sources: ids.map((unique_id) => ({
    unique_id,
    freshness: { warn_after: threshold, error_after: null },
    filter,
  })),
});
const manifest = (nodes: unknown[], sources: string[], freshness: unknown = fresh(sources)) => ({
  nodes,
  sources: sources.map(src),
  freshness,
});
const project = (base: ReturnType<typeof manifest>, head: ReturnType<typeof manifest>) =>
  projectDbtSourceFreshnessLineage({ base, head, modelIds: ['model.pkg.root'] } as never);

describe('dbt source freshness lineage evidence', () => {
  it('connects changed filters to stable shared upstream sources with bounded witnesses', () => {
    const sid = 'source.pkg.raw.orders';
    const graph = [
      model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
      model('model.pkg.left', ['model.pkg.shared']),
      model('model.pkg.right', ['model.pkg.shared']),
      model('model.pkg.shared', [sid]),
    ];
    const before = manifest(graph, [sid]);
    const after = manifest(
      graph,
      [sid],
      fresh([sid], { state: 'resolved', identity: 'private-filter' }),
    );
    const result = project(before, after);
    expect(result.findings).toEqual([
      expect.objectContaining({
        model_id: 'model.pkg.root',
        source_id: sid,
        filter_change: 'filter-introduced',
        base_node_ids: ['model.pkg.root', 'model.pkg.left', 'model.pkg.shared', sid],
        head_node_ids: ['model.pkg.root', 'model.pkg.left', 'model.pkg.shared', sid],
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(result.lineageDiagnostics).toEqual([]);
    expect(result.filterDiagnostics).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('private-filter');
  });

  it('connects a retained source across changed routes and does not confuse package IDs', () => {
    const alpha = 'source.alpha.raw.orders';
    const beta = 'source.beta.raw.orders';
    const before = manifest(
      [model('model.pkg.root', ['model.pkg.old', beta]), model('model.pkg.old', [alpha])],
      [alpha, beta],
    );
    const after = manifest(
      [model('model.pkg.root', ['model.pkg.new', beta]), model('model.pkg.new', [alpha])],
      [alpha, beta],
      fresh([alpha, beta], { state: 'resolved', identity: 'opaque' }),
    );
    const result = project(before, after);
    expect(result.findings.map((f) => [f.source_id, f.filter_change])).toEqual([
      [alpha, 'filter-introduced'],
      [beta, 'filter-introduced'],
    ]);
    expect(result.findings[0]?.base_node_ids).toContain('model.pkg.old');
    expect(result.findings[0]?.head_node_ids).toContain('model.pkg.new');
  });

  it('omits models with newly added dependencies while retaining per-model stable results', () => {
    const stable = 'source.pkg.raw.stable';
    const before = manifest([model('model.pkg.root', [stable])], [stable]);
    const head = manifest(
      [model('model.pkg.root', [stable, 'source.pkg.raw.new'])],
      [stable, 'source.pkg.raw.new'],
      fresh([stable, 'source.pkg.raw.new'], { state: 'resolved', identity: 'opaque' }),
    );
    expect(project(before, head).findings).toEqual([]);
  });

  it('surfaces incomplete traversal separately from unavailable and disabled filters', () => {
    const good = 'source.pkg.raw.good';
    const unknown = 'source.pkg.raw.unknown';
    const disabled = 'source.pkg.raw.disabled';
    const before = manifest(
      [
        model('model.pkg.root', [good, unknown, disabled, 'model.pkg.cycle']),
        model('model.pkg.cycle', ['model.pkg.cycle']),
      ],
      [good, unknown, disabled],
      {
        sources: [
          {
            unique_id: good,
            freshness: { warn_after: threshold, error_after: null },
            filter: { state: 'absent' },
          },
          {
            unique_id: unknown,
            freshness: { warn_after: threshold, error_after: null },
            filter: { state: 'unknown' },
          },
          { unique_id: disabled, freshness: null, filter: { state: 'absent' } },
        ],
      },
    );
    const head = manifest(
      [
        model('model.pkg.root', [good, unknown, disabled, 'model.pkg.cycle']),
        model('model.pkg.cycle', ['model.pkg.cycle']),
      ],
      [good, unknown, disabled],
      {
        sources: [
          {
            unique_id: good,
            freshness: { warn_after: threshold, error_after: null },
            filter: { state: 'resolved', identity: 'opaque' },
          },
          {
            unique_id: unknown,
            freshness: { warn_after: threshold, error_after: null },
            filter: { state: 'absent' },
          },
          {
            unique_id: disabled,
            freshness: { warn_after: threshold, error_after: null },
            filter: { state: 'resolved', identity: 'opaque' },
          },
        ],
      },
    );
    const result = project(before, head);
    expect(result.findings).toEqual([]);
    expect(result.lineageDiagnostics).toEqual([
      expect.objectContaining({ model_id: 'model.pkg.root', side: 'base', reason: 'cycle' }),
      expect.objectContaining({ model_id: 'model.pkg.root', side: 'head', reason: 'cycle' }),
    ]);
    expect(
      result.filterDiagnostics.map(({ source_id, side, reason }) => [source_id, side, reason]),
    ).toEqual([
      [disabled, 'base', 'disabled-check'],
      [unknown, 'base', 'unknown-filter'],
    ]);
  });
});
