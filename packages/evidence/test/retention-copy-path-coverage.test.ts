import { describe, expect, it } from 'vitest';
import { assessRetentionCopyPathCoverage } from '../src/retention-copy-path-coverage.js';

const asset = (id: string, revision = 'rev-1') => ({
  repository: 'acme/data',
  revision,
  asset: id,
});
const edge = (from: string, to: string, revision = 'rev-1') => ({
  from: asset(from),
  to: asset(to, revision),
});
const declaration = (id: string) => ({ ...asset(id), declarationId: `decl.${id}` });
const deletion = (id: string) => ({ ...asset(id), pathId: `delete.${id}` });
const review = (copyEdges: ReturnType<typeof edge>[], ids: string[], complete = true) =>
  assessRetentionCopyPathCoverage({
    root: asset('source'),
    inventory: ids.map((id) => asset(id)),
    retentionDeclarations: ids.map(declaration),
    deletionPaths: ids.map(deletion),
    copyEdges,
    inventoryComplete: complete,
    copyInventoryComplete: complete,
  });

describe('retention copy path coverage', () => {
  it('covers a fully declared and deletable copy chain', () => {
    const result = review(
      [edge('source', 'replica'), edge('replica', 'archive')],
      ['source', 'replica', 'archive'],
    );
    expect(result.status).toBe('covered');
    expect(result.reachable).toHaveLength(3);
    expect(result.witnesses).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('keeps a missing intermediate record unknown while preserving confirmed gaps elsewhere', () => {
    const result = assessRetentionCopyPathCoverage({
      root: asset('source'),
      inventory: [asset('source'), asset('leaf')],
      retentionDeclarations: [declaration('source'), declaration('leaf')],
      deletionPaths: [deletion('source'), deletion('leaf')],
      copyEdges: [edge('source', 'middle'), edge('middle', 'leaf')],
      inventoryComplete: true,
      copyInventoryComplete: true,
    });
    expect(result.unknowns.map((node) => node.asset)).toContain('middle');
    expect(result.unknowns[0]?.deletionPath).toBe('unknown');
  });

  it('returns a deterministic shortest witness in a diamond graph', () => {
    const edges = [
      edge('source', 'right'),
      edge('source', 'left'),
      edge('left', 'sink'),
      edge('right', 'sink'),
    ];
    const result = review(edges, ['source', 'left', 'right', 'sink']);
    expect(result.status).toBe('covered');
    const missing = assessRetentionCopyPathCoverage({
      root: asset('source'),
      inventory: ['source', 'left', 'right', 'sink'].map((id) => asset(id)),
      retentionDeclarations: ['source', 'left', 'right'].map(declaration),
      deletionPaths: ['source', 'left', 'right'].map(deletion),
      copyEdges: edges,
      inventoryComplete: true,
      copyInventoryComplete: true,
    });
    expect(missing.witnesses[0]?.path.map((node) => node.asset)).toEqual([
      'source',
      'left',
      'sink',
    ]);
  });

  it('terminates on cycles and does not infer copy deletion from its source', () => {
    const result = assessRetentionCopyPathCoverage({
      root: asset('source'),
      inventory: [asset('source'), asset('replica')],
      retentionDeclarations: [declaration('source'), declaration('replica')],
      deletionPaths: [deletion('source')],
      copyEdges: [edge('source', 'replica'), edge('replica', 'source')],
      inventoryComplete: true,
      copyInventoryComplete: true,
    });
    expect(result.status).toBe('gap');
    expect(result.witnesses.map((node) => node.asset)).toEqual(['replica']);
    expect(result.witnesses[0]?.deletionPath).toBe('missing');
  });

  it('keeps a cross-revision copy edge unknown and does not traverse it', () => {
    const result = review([edge('source', 'other', 'rev-2')], ['source']);
    expect(result.status).toBe('unknown');
    expect(result.reachable.map((node) => node.asset)).toEqual(['source']);
    expect(result.unknowns.map((node) => node.asset)).toEqual(['source']);
  });

  it('keeps absent observations unknown when copy inventory is incomplete', () => {
    const result = review([edge('source', 'replica')], ['source', 'replica'], false);
    expect(result.status).toBe('unknown');
    expect(result.witnesses).toEqual([]);
    expect(result.unknowns).toHaveLength(2);
  });
});
