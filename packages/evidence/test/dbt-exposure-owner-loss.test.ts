import { describe, expect, it } from 'vitest';
import {
  compareDbtExposureOwnerLoss,
  type DbtExposureOwnerSnapshot,
} from '../src/dbt-exposure-owner-loss.js';

const dashboard = 'exposure.sales.dashboard';
const root = 'model.core.accounts';
const location = (line: number) => ({ path: 'models/exposures.yml', line });
const exposure = (unique_id: string, owner_present: boolean | null, nodes = [root]) => ({
  unique_id,
  owner_present,
  depends_on: { nodes },
  source_location: location(10),
});
const model = (unique_id: string, classified: boolean | null, nodes: string[] = []) => ({
  unique_id,
  classified,
  depends_on: { nodes },
  source_location: { path: 'models/schema.yml', line: 20 },
});
const owned = exposure(dashboard, true);
const removed = exposure(dashboard, false);
const classified = model(root, true);
const snapshot = (
  exposures: DbtExposureOwnerSnapshot['exposures'],
  models: DbtExposureOwnerSnapshot['models'] = [classified],
): DbtExposureOwnerSnapshot => ({ inventoryComplete: true, exposures, models });
const before = snapshot([owned]);
const after = snapshot([removed]);
const compare = (previous: DbtExposureOwnerSnapshot, current: DbtExposureOwnerSnapshot) =>
  compareDbtExposureOwnerLoss({ before: previous, after: current });

describe('dbt exposure owner loss', () => {
  it('retains both exposure locations and only normalized witness fields', () => {
    const source_location = { path: 'reports/new.yml', line: 42 };
    const current = { ...removed, source_location: { ...source_location, contact: 'private' } };
    const upstream = {
      ...classified,
      source_location: { ...classified.source_location, extra: 'private' },
    };
    const previous = { ...owned, owner: { contact: 'private' } };
    expect(compare(snapshot([previous]), snapshot([current], [upstream]))).toStrictEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
      losses: [
        {
          exposure_id: dashboard,
          previous_location: owned.source_location,
          current_location: source_location,
          witnesses: [
            {
              classified_model_id: root,
              path: [{ unique_id: root, source_location: classified.source_location }],
            },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps one shortest route per classified ancestor through a cyclic diamond in stable order', () => {
    const a = 'model.sales.a';
    const b = 'model.sales.b';
    const c = 'model.sales.c';
    const far = 'model.core.ledger';
    const models = [
      model(c, false, [a, root]),
      model(b, false, [root, far]),
      model(a, false, [c, far]),
      model(far, true, [root]),
      classified,
    ];
    const second = 'exposure.ops.dashboard';
    const previous = snapshot([owned, exposure(second, true)]);
    const current = snapshot(
      [exposure(dashboard, false, [c, b, a]), exposure(second, false)],
      models,
    );
    const result = compare(previous, current);
    expect(result.diagnostics).toEqual([]);
    expect(result.losses.map((loss) => loss.exposure_id)).toEqual([second, dashboard]);
    expect(
      result.losses[1]?.witnesses.map((witness) => [
        witness.classified_model_id,
        witness.path.map((step) => step.unique_id),
      ]),
    ).toEqual([
      [far, [a, far]],
      [root, [b, root]],
    ]);
    const reversed = snapshot(
      [exposure(second, false), exposure(dashboard, false, [a, b, c])],
      models.toReversed().map((item) => ({
        ...item,
        depends_on: { nodes: item.depends_on.nodes.toReversed() },
      })),
    );
    expect(compare(snapshot(previous.exposures.toReversed()), reversed)).toStrictEqual(result);
  });

  it('prefers a direct edge over an earlier indirect route and follows classified intermediates', () => {
    const a = 'model.core.a';
    const result = compare(
      before,
      snapshot(
        [exposure(dashboard, false, [a, root])],
        [model(a, true, [root]), model(root, true, ['model.core.z']), model('model.core.z', true)],
      ),
    );
    expect(result.losses[0]?.witnesses.map((w) => w.path.map((step) => step.unique_id))).toEqual([
      [a],
      [root],
      [root, 'model.core.z'],
    ]);
  });

  it('separates packages and ignores replacements, additions, deletions and already absent owners', () => {
    const other = 'exposure.ops.dashboard';
    const existing = 'exposure.sales.existing';
    const previous = snapshot([
      owned,
      exposure(other, true),
      exposure(existing, false),
      exposure('exposure.old.report', true),
    ]);
    // A replacement and an unchanged owner both normalize to present.
    const current = snapshot([
      exposure(other, true),
      exposure(existing, false),
      exposure('exposure.new.report', false),
      removed,
    ]);
    expect(compare(previous, current).losses.map((loss) => loss.exposure_id)).toEqual([dashboard]);
    expect(compare(after, before).losses).toEqual([]);
  });

  it('uses current declared edges and explicit flags only, including for unclassified cycles', () => {
    const unrelated = 'model.other.accounts';
    const sensitive = 'model.sales.sensitive';
    const result = compare(
      before,
      snapshot(
        [exposure(dashboard, false, [sensitive])],
        [classified, model(sensitive, false, [unrelated]), model(unrelated, false, [sensitive])],
      ),
    );
    expect(result.losses).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(compare(before, snapshot([exposure(dashboard, false, [])])).losses).toEqual([]);
  });

  it('diagnoses unknown owners on either side without suppressing independent losses', () => {
    const a = 'exposure.ops.a';
    const b = 'exposure.ops.b';
    const unknown = { unique_id: b, source_location: location(1), depends_on: { nodes: [root] } };
    const previous = snapshot([owned, exposure(a, null), exposure(b, true)]);
    const current = snapshot([unknown, removed, exposure(a, false)]);
    const result = compare(previous, current);
    expect(result.losses.map((loss) => loss.exposure_id)).toEqual([dashboard]);
    expect(result.diagnostics).toEqual([
      { side: 'before', exposure_id: a, code: 'unresolved-owner' },
      { side: 'after', exposure_id: b, code: 'unresolved-owner' },
    ]);
    expect(
      compare(snapshot(previous.exposures.toReversed()), snapshot(current.exposures.toReversed())),
    ).toEqual(result);
  });

  it.each(['before', 'after'] as const)(
    'suppresses losses with an incomplete %s inventory',
    (side) => {
      const input = { before, after };
      const result = compareDbtExposureOwnerLoss({
        ...input,
        [side]: { ...input[side], inventoryComplete: false },
      });
      expect(result.losses).toEqual([]);
      expect(result.diagnostics).toEqual([{ side, code: 'incomplete-inventory' }]);
    },
  );

  it('distinguishes missing dependencies, dangling references and unknown classification from empty lists', () => {
    const unknown = 'model.core.unknown';
    const missing = 'model.core.missing';
    const current = snapshot(
      [exposure(dashboard, false, [root, unknown, missing])],
      [classified, model(unknown, null)],
    );
    const previous = snapshot([
      { unique_id: dashboard, owner_present: true, source_location: location(1) },
    ]);
    const result = compare(previous, current);
    expect(result.losses).toEqual([]);
    expect(result.diagnostics).toEqual([
      { side: 'before', exposure_id: dashboard, code: 'incomplete-input', node_id: dashboard },
      { side: 'after', exposure_id: dashboard, code: 'unresolved-node', node_id: missing },
      {
        side: 'after',
        exposure_id: dashboard,
        code: 'unresolved-classification',
        node_id: unknown,
      },
    ]);
    expect(compare(before, current).losses).toEqual([]);
    const incomplete = snapshot([removed], [{ ...classified, depends_on: {} }]);
    expect(compare(before, incomplete)).toMatchObject({
      losses: [],
      diagnostics: [{ code: 'incomplete-input', side: 'after', node_id: root }],
    });
  });

  it('limits an unresolved classification to exposures that reach it', () => {
    const other = 'exposure.ops.dashboard';
    const unknown = 'model.ops.missing_flag';
    const previous = snapshot([owned, exposure(other, true)]);
    const current = snapshot(
      [removed, exposure(other, false, [root, unknown])],
      [classified, { unique_id: unknown, source_location: location(8), depends_on: { nodes: [] } }],
    );
    const result = compare(previous, current);
    expect(result.losses.map((loss) => loss.exposure_id)).toEqual([dashboard]);
    expect(result.diagnostics).toEqual([
      { side: 'after', exposure_id: other, code: 'unresolved-classification', node_id: unknown },
    ]);
  });

  it('discards partial results at the work bound', () => {
    const chain = Array.from({ length: 500 }, (_, i) =>
      model(`model.core.m${i}`, true, i ? [`model.core.m${i - 1}`] : []),
    );
    const first = 'exposure.ops.earlier';
    const result = compare(
      snapshot([exposure(first, true), owned]),
      snapshot(
        [exposure(first, false), exposure(dashboard, false, ['model.core.m499'])],
        [classified, ...chain],
      ),
    );
    expect(result.losses).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'traversal-limit', side: 'after' }]);
  });

  it.each([
    ['missing completeness', { ...after, inventoryComplete: undefined }],
    ['missing exposures', { ...after, exposures: null }],
    ['missing models', { ...after, models: undefined }],
    ['duplicate exposure', snapshot([removed, removed])],
    ['duplicate model', snapshot([removed], [classified, classified])],
    ['unqualified exposure', snapshot([exposure('exposure.dashboard', false)])],
    ['wrong kind', snapshot([removed], [model(dashboard, true)])],
    ['empty package', snapshot([removed], [model('model..accounts', true)])],
    ['invalid dependency', snapshot([exposure(dashboard, false, ['accounts'])])],
    ['duplicate edge', snapshot([exposure(dashboard, false, [root, root])])],
    [
      'malformed dependencies',
      { ...after, models: [{ ...classified, depends_on: { nodes: 'bad' } }] },
    ],
    ['missing location', { ...after, exposures: [{ ...removed, source_location: undefined }] }],
    ['invalid flag', { ...after, exposures: [{ ...removed, owner_present: 'private' }] }],
    ['invalid classification', { ...after, models: [{ ...classified, classified: 1 }] }],
    ['invalid line', snapshot([{ ...removed, source_location: location(0) }])],
    [
      'unsafe path',
      snapshot([removed], [{ ...classified, source_location: { path: '../x', line: 1 } }]),
    ],
    [
      'contact in path',
      snapshot([{ ...removed, source_location: { path: 'private@example.invalid', line: 1 } }]),
    ],
    ['contact in ID', snapshot([exposure('exposure.pkg.private@example.invalid', false)])],
    ['oversized ID', snapshot([exposure('exposure.pkg.' + 'x'.repeat(500), false)])],
    [
      'record limit',
      snapshot(Array.from({ length: 5001 }, (_, i) => exposure(`exposure.pkg.d${i}`, false))),
    ],
    [
      'edge limit',
      snapshot([
        exposure(
          dashboard,
          false,
          Array.from({ length: 20001 }, (_, i) => `model.pkg.m${i}`),
        ),
      ]),
    ],
  ])('rejects %s without echoing input', (_, invalid) => {
    expect(() => compare(before, invalid as DbtExposureOwnerSnapshot)).toThrow(
      /^invalid dbt exposure owner loss input$/,
    );
  });
});
