import { describe, expect, it } from 'vitest';
import { assessRetentionPathCoverage } from '../src/retention-path-coverage.js';

const asset = (
  repository: string,
  revision: string,
  asset: string,
  source?: { path: string; line: number },
) => ({
  repository,
  revision,
  asset,
  ...(source ? { source } : {}),
});
const declaration = (
  repository: string,
  revision: string,
  assetId: string,
  declarationId = 'decl.policy',
) => ({
  ...asset(repository, revision, assetId),
  declarationId,
});
const path = (repository: string, revision: string, assetId: string, pathId = 'delete.job') => ({
  ...asset(repository, revision, assetId),
  pathId,
});
const assess = (
  inventory: unknown[],
  retentionDeclarations: unknown[],
  deletionPaths: unknown[],
  inventoryComplete: boolean,
) =>
  assessRetentionPathCoverage({
    inventory,
    retentionDeclarations,
    deletionPaths,
    inventoryComplete,
  } as never);

describe('retention path coverage', () => {
  it('keeps explicit retention separate from deletion path and reports retained assets without a path', () => {
    const result = assess(
      [
        asset('acme/data', 'rev-1', 'warehouse.customer', {
          path: 'models/customer.yml',
          line: 12,
        }),
      ],
      [declaration('acme/data', 'rev-1', 'warehouse.customer')],
      [],
      true,
    );
    expect(result.results[0]).toMatchObject({
      retentionDeclaration: { status: 'observed', declarationIds: ['decl.policy'] },
      deletionPath: { status: 'missing', pathIds: [] },
      source: { path: 'models/customer.yml', line: 12 },
      evidenceLevel: 'model_inferred',
    });
  });

  it('matches repository, revision and full asset identity, never a short asset name alone', () => {
    const result = assess(
      [asset('acme/one', 'rev-1', 'model.orders'), asset('acme/two', 'rev-1', 'model.orders')],
      [],
      [path('acme/two', 'rev-1', 'model.orders')],
      true,
    );
    expect(result.results.map((row) => row.deletionPath.status)).toEqual(['missing', 'observed']);
  });

  it('leaves absent coverage unknown when discovery is incomplete', () => {
    const result = assess([asset('acme/data', 'rev-1', 'model.customer')], [], [], false);
    expect(result.results[0]?.retentionDeclaration.status).toBe('unknown');
    expect(result.results[0]?.deletionPath.status).toBe('unknown');
  });

  it('deduplicates repeated records and produces the same result after reordering inputs', () => {
    const inventory = [
      asset('acme/data', 'rev-1', 'model.customer'),
      asset('acme/data', 'rev-1', 'model.customer'),
    ];
    const declarations = [
      declaration('acme/data', 'rev-1', 'model.customer'),
      declaration('acme/data', 'rev-1', 'model.customer'),
    ];
    const paths = [
      path('acme/data', 'rev-1', 'model.customer'),
      path('acme/data', 'rev-1', 'model.customer'),
    ];
    const first = assess(inventory, declarations, paths, true);
    const second = assess(
      [...inventory].reverse(),
      [...declarations].reverse(),
      [...paths].reverse(),
      true,
    );
    expect(first).toEqual(second);
    expect(first.results).toHaveLength(1);
    expect(first.results[0]?.retentionDeclaration.status).toBe('observed');
    expect(first.results[0]?.deletionPath.status).toBe('observed');
  });

  it('deduplicates inventory sources by path and line regardless of object shape', () => {
    const first = { path: 'models/customer.yml', line: 12 };
    const reordered = { line: 12, path: 'models/customer.yml' };
    const extended = { path: 'models/customer.yml', line: 12, note: 'ignored' };
    const result = assess(
      [
        asset('acme/data', 'rev-1', 'model.customer', first),
        asset('acme/data', 'rev-1', 'model.customer', reordered),
        asset('acme/data', 'rev-1', 'model.customer', extended),
      ],
      [],
      [],
      true,
    );

    expect(result.results[0]?.source).toEqual({ path: 'models/customer.yml', line: 12 });
  });

  it('returns unknown for conflicting declarations or deletion paths', () => {
    const result = assess(
      [asset('acme/data', 'rev-1', 'model.customer')],
      [
        declaration('acme/data', 'rev-1', 'model.customer', 'decl.one'),
        declaration('acme/data', 'rev-1', 'model.customer', 'decl.two'),
      ],
      [
        path('acme/data', 'rev-1', 'model.customer', 'job.one'),
        path('acme/data', 'rev-1', 'model.customer', 'job.two'),
      ],
      true,
    );
    expect(result.results[0]?.retentionDeclaration.status).toBe('unknown');
    expect(result.results[0]?.deletionPath.status).toBe('unknown');
  });

  it('rejects malformed identifiers without echoing input and bounds total work', () => {
    expect(() =>
      assess([asset('secret payload', 'rev-1', 'model.customer')], [], [], true),
    ).toThrow('Invalid retention path coverage input');
    expect(() => assess([asset('acme/data', 'rev-1', '../customer')], [], [], true)).toThrow(
      'Invalid retention path coverage input',
    );
    expect(() =>
      assess(
        Array.from({ length: 10001 }, (_, index) => asset('acme/data', 'rev-1', `model.${index}`)),
        [],
        [],
        true,
      ),
    ).toThrow('Invalid retention path coverage input');
  });
});
