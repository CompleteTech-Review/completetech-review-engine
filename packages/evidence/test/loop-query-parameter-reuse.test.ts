import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareLoopQueryParameterReuse } from '../src/loop-query-parameter-reuse.js';

const site = (overrides: Record<string, unknown> = {}) => ({
  functionIdentity: 'fn/orders',
  siteIdentity: 'query/orders',
  functionName: 'loadOrders',
  file: 'src/orders.ts',
  line: 10,
  queryIdentity: 'orders-by-customer',
  readOnly: true,
  readSafety: 'isolated',
  loops: [
    { loopIdentity: 'outer/customers', upperBound: 8 },
    { loopIdentity: 'inner/orders', upperBound: 20 },
  ],
  arguments: [
    { argumentIdentity: 'customer-id', loopDependencies: ['outer/customers'] },
    { argumentIdentity: 'order-id', loopDependencies: ['inner/orders'] },
  ],
  ...overrides,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopQueryParameterReuse({ before: before as never, after: after as never });

describe('loop query parameter reuse', () => {
  it('documents the before and after dependency requirements consistently', () => {
    const documentation = readFileSync(
      new URL('../../../docs/architecture/loop-query-parameter-reuse.md', import.meta.url),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(documentation).toContain(
      "was present in at least one argument's dependency set before and absent from every argument's dependency set after",
    );
    expect(documentation).toContain(
      'requires at least one argument to have depended on the loop before and none to depend on it after',
    );
  });

  it('reports the nested loop that stopped contributing to every argument', () => {
    const result = compare(
      snapshot(site()),
      snapshot(
        site({
          line: 42,
          arguments: [
            { argumentIdentity: 'customer-id', loopDependencies: ['outer/customers'] },
            { argumentIdentity: 'order-id', loopDependencies: ['outer/customers'] },
          ],
        }),
      ),
    );
    expect(result).toMatchObject({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'loop-stopped-contributing',
          loopIdentity: 'inner/orders',
          functionIdentity: 'fn/orders',
          siteIdentity: 'query/orders',
          queryIdentity: 'orders-by-customer',
          before: { file: 'src/orders.ts', line: 10, upperBound: 20 },
          after: { file: 'src/orders.ts', line: 42, upperBound: 20 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('finds complete invariance and preserves a remaining outer-only parameter', () => {
    const result = compare(
      snapshot(site()),
      snapshot(
        site({
          arguments: [
            { argumentIdentity: 'customer-id', loopDependencies: [] },
            { argumentIdentity: 'order-id', loopDependencies: [] },
          ],
        }),
      ),
    );
    expect(
      result.diagnostics.map((item) =>
        item.code === 'inconclusive' ? item.code : item.loopIdentity,
      ),
    ).toEqual(['inner/orders', 'outer/customers']);
  });

  it('suppresses a loop that still contributes to one argument', () => {
    const result = compare(
      snapshot(site()),
      snapshot(
        site({
          arguments: [
            { argumentIdentity: 'customer-id', loopDependencies: ['outer/customers'] },
            { argumentIdentity: 'order-id', loopDependencies: ['inner/orders'] },
          ],
        }),
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('pairs moved sites by stable identity and retains both locations', () => {
    const result = compare(
      snapshot(site()),
      snapshot(
        site({
          file: 'src/archive/orders.ts',
          line: 90,
          arguments: [
            { argumentIdentity: 'customer-id', loopDependencies: [] },
            { argumentIdentity: 'order-id', loopDependencies: [] },
          ],
        }),
      ),
    );
    expect(result.diagnostics[0]).toMatchObject({
      before: { file: 'src/orders.ts', line: 10 },
      after: { file: 'src/archive/orders.ts', line: 90 },
    });
  });

  it('suppresses unsafe, single-iteration, changed-query and non-read-only evidence', () => {
    const invariant = [
      { argumentIdentity: 'customer-id', loopDependencies: [] },
      { argumentIdentity: 'order-id', loopDependencies: [] },
    ];
    expect(
      compare(snapshot(site()), snapshot(site({ readOnly: false, arguments: invariant })))
        .diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(site()),
        snapshot(site({ readSafety: 'may-intervene', arguments: invariant })),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(site()),
        snapshot(site({ queryIdentity: 'other-query', arguments: invariant })),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(
          site({
            loops: [
              { loopIdentity: 'outer/customers', upperBound: 1 },
              { loopIdentity: 'inner/orders', upperBound: 1 },
            ],
          }),
        ),
        snapshot(
          site({
            arguments: invariant,
            loops: [
              { loopIdentity: 'outer/customers', upperBound: 1 },
              { loopIdentity: 'inner/orders', upperBound: 1 },
            ],
          }),
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not infer missing dependency or purity evidence and rejects duplicate sites', () => {
    expect(compare(snapshot(site()), snapshot(site({ arguments: null })))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(compare(snapshot(site()), snapshot(site({ readOnly: null })))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    const duplicate = site();
    expect(() => compare(snapshot(duplicate), snapshot(duplicate, duplicate))).toThrow();
  });
});
