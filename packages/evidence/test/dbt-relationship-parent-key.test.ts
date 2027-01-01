import { describe, expect, it } from 'vitest';
import { compareDbtRelationshipParentKey } from '../src/dbt-relationship-parent-key.js';

const model = (unique_id: string) => ({ unique_id, resource_type: 'model' });
const relationship = (
  unique_id: string,
  child = 'model.pkg.child',
  parent = 'model.pkg.parent',
  childColumn = 'parent_id',
  parentColumn = 'id',
) => ({
  unique_id,
  resource_type: 'test',
  child_model_id: child,
  column_name: childColumn,
  depends_on: { nodes: [child, parent] },
  test_metadata: { name: 'relationships', kwargs: { field: parentColumn, to: `ref('${parent}')` } },
  config: { enabled: true },
});
const unique = (
  unique_id: string,
  parent = 'model.pkg.parent',
  column = 'id',
  config = { enabled: true },
) => ({
  unique_id,
  resource_type: 'test',
  depends_on: { nodes: [parent] },
  test_metadata: { name: 'unique', kwargs: { column_name: column } },
  config,
});
const manifest = (nodes: object[], complete = true) => ({ complete, nodes });
const withoutUnique = (nodes: object[]) =>
  nodes.filter(
    (node) => (node as { test_metadata?: { name?: string } }).test_metadata?.name !== 'unique',
  );
const compare = (before: ReturnType<typeof manifest>, after: ReturnType<typeof manifest>) =>
  compareDbtRelationshipParentKey({ before: before as never, after: after as never });
const base = [
  model('model.pkg.child'),
  model('model.pkg.parent'),
  relationship('test.pkg.rel'),
  unique('test.pkg.key'),
];

describe('dbt relationship parent key', () => {
  it('reports loss only for a stable relationship and exact parent column', () => {
    const result = compare(manifest(base), manifest(withoutUnique(base)));
    expect(result.findings).toEqual([
      {
        relationship_test_id: 'test.pkg.rel',
        child_model_id: 'model.pkg.child',
        child_column: 'parent_id',
        parent_model_id: 'model.pkg.parent',
        parent_column: 'id',
        replacement_test_ids: [],
        status: 'lost',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('accepts an equivalent replacement and ignores a same-named column on another model', () => {
    const after = [
      ...withoutUnique(base),
      unique('test.pkg.replacement'),
      unique('test.pkg.other-model', 'model.pkg.other'),
    ];
    const result = compare(manifest(base), manifest(after));
    expect(result.findings[0]).toMatchObject({
      status: 'preserved',
      replacement_test_ids: ['test.pkg.replacement'],
    });
  });

  it('keeps shared-parent children independent and marks a retargeted relationship incomparable', () => {
    const second = relationship('test.pkg.rel2', 'model.pkg.child2');
    const before = [...base, model('model.pkg.child2'), second];
    const after = [...withoutUnique(before), unique('test.pkg.new-key')];
    const result = compare(manifest(before), manifest(after));
    expect(result.findings.map((finding) => finding.relationship_test_id)).toEqual([
      'test.pkg.rel',
      'test.pkg.rel2',
    ]);
    const retargeted = {
      ...relationship('test.pkg.rel', 'model.pkg.child', 'model.pkg.other'),
      depends_on: { nodes: ['model.pkg.child', 'model.pkg.other'] },
    };
    expect(
      compare(
        manifest(base),
        manifest([
          ...base.filter((node) => !('unique_id' in node) || node.unique_id !== 'test.pkg.rel'),
          model('model.pkg.other'),
          retargeted,
        ]),
      ).uncomparable,
    ).toContainEqual({ relationship_test_id: 'test.pkg.rel', reason: 'relationship-retargeted' });
  });

  it('does not infer loss from incomplete manifests', () => {
    const result = compare(manifest(base), manifest(base, false));
    expect(result.findings).toEqual([]);
    expect(result.uncomparable).toContainEqual({ reason: 'incomplete-after-manifest' });
  });

  it('separates disabled, filtered, ambiguous and unsupported declarations', () => {
    const disabledRel = { ...relationship('test.pkg.disabled'), config: { enabled: false } };
    const filteredRel = {
      ...relationship('test.pkg.filtered'),
      config: { enabled: true, where: 'active' },
    };
    const ambiguous = {
      ...relationship('test.pkg.ambiguous'),
      depends_on: { nodes: ['model.pkg.child', 'model.pkg.parent', 'model.pkg.other'] },
    };
    const custom = {
      ...relationship('test.pkg.custom'),
      test_metadata: { name: 'custom_relationship', kwargs: { field: 'id', to: 'ref(parent)' } },
    };
    const result = compare(
      manifest([...base, model('model.pkg.other'), disabledRel, filteredRel, ambiguous, custom]),
      manifest(base),
    );
    expect(result.uncomparable).toEqual(
      expect.arrayContaining([
        { relationship_test_id: 'test.pkg.disabled', reason: 'disabled-relationship-test' },
        { relationship_test_id: 'test.pkg.filtered', reason: 'filtered-relationship-test' },
        { relationship_test_id: 'test.pkg.ambiguous', reason: 'ambiguous-relationship-target' },
        { relationship_test_id: 'test.pkg.custom', reason: 'unsupported-relationship-test' },
      ]),
    );
  });

  it('does not report a loss without a prior declared uniqueness guarantee', () => {
    const result = compare(manifest(withoutUnique(base)), manifest(withoutUnique(base)));
    expect(result.findings).toEqual([]);
  });

  it('classifies disabled and filtered uniqueness declarations separately', () => {
    const old = manifest(base);
    const withoutKey = withoutUnique(base);
    const disabled = { ...unique('test.pkg.key-disabled'), config: { enabled: false } };
    const filtered = {
      ...unique('test.pkg.key-filtered'),
      config: { enabled: true, where: 'active' },
    };
    expect(compare(old, manifest([...withoutKey, disabled])).uncomparable).toContainEqual(
      expect.objectContaining({
        reason: 'disabled-uniqueness-test',
        node_id: 'test.pkg.key-disabled',
      }),
    );
    expect(compare(old, manifest([...withoutKey, filtered])).uncomparable).toContainEqual(
      expect.objectContaining({
        reason: 'filtered-uniqueness-test',
        node_id: 'test.pkg.key-filtered',
      }),
    );
  });
});
