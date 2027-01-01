import { describe, expect, it } from 'vitest';
import { compareDbtSeedLabelRename as compare } from '../src/dbt-seed-label-rename.js';

const seedId = 'seed.alpha.s';
const otherId = 'seed.beta.s';
const consumer = 'model.alpha.m';
const seed = (columns: string[], unique_id = seedId) =>
  ({ unique_id, resource_type: 'seed', columns }) as const;
const model = (unique_id = consumer, nodes = [seedId]) =>
  ({ unique_id, resource_type: 'model', depends_on: { nodes } }) as const;
const label = (column_name = 'old', classification_id = 'label_a', seed_id = seedId) => ({
  seed_id,
  column_name,
  classification_id,
});
const rename = (old_column_name = 'old', new_column_name = 'new', seed_id = seedId) => ({
  seed_id,
  old_column_name,
  new_column_name,
  trusted: true,
});
const edge = (
  from_column_name: string,
  to_model_id = consumer,
  to_column_name = 'out',
  from_model_id = seedId,
) => ({
  from_model_id,
  from_column_name,
  to_model_id,
  to_column_name,
  resolved: true,
});
const inventory = (column: string) => ({
  complete: true,
  nodes: [seed([column]), model()],
  column_edges: [edge(column)],
});
const fixture = () => ({
  base: inventory('old'),
  head: inventory('new'),
  renames: [rename()],
  base_classifications: [label()],
  head_classifications: [label()],
});
const names = { seed_id: seedId, old_column_name: 'old', new_column_name: 'new' };

describe('dbt seed label rename', () => {
  it('identifies the stranded subset of missing declarations with both direct witnesses', () => {
    const input = fixture();
    input.base_classifications.push(label('old', 'label_c'), label('old', 'label_b'), label());
    input.head_classifications.push(label('new', 'label_b'), label('new', 'label_d'));
    expect(compare(input)).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
      findings: [
        {
          ...names,
          consumer_id: consumer,
          missing_classification_ids: ['label_a', 'label_c'],
          stranded_classification_ids: ['label_a'],
          base_witness: [seedId + '.old', consumer + '.out'],
          witness: [seedId + '.new', consumer + '.out'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('separates a missing label from a declaration still present under the old name', () => {
    const input = fixture();
    const result = compare({ ...input, head_classifications: [] });
    expect(result.findings).toMatchObject([
      {
        missing_classification_ids: ['label_a'],
        stranded_classification_ids: [],
      },
    ]);
    input.head_classifications.push(label('new'));
    expect(compare(input).findings).toEqual([]);
  });

  it('ignores coordinated moves, unclassified columns and speculative matches', () => {
    const input = fixture();
    expect(compare({ ...input, head_classifications: [label('new')] }).findings).toEqual([]);
    expect(compare({ ...input, base_classifications: [] }).findings).toEqual([]);
    expect(compare({ ...input, renames: [] }).findings).toEqual([]);
    expect(compare({ ...input, renames: [{ ...rename(), trusted: false }] }).findings).toEqual([]);
  });

  it('requires removal and addition in the same retained header, even with an explicit map', () => {
    const input = fixture();
    const dropped = { complete: true, nodes: [seed([]), model()], column_edges: [] };
    expect(compare({ ...input, head: dropped, renames: [] }).findings).toEqual([]);
    for (const head of [dropped, { ...inventory('new'), nodes: [seed(['old', 'new']), model()] }]) {
      expect(compare({ ...input, head })).toMatchObject({
        findings: [],
        diagnostics: [{ code: 'header-mismatch', ...names }],
      });
    }
    const base = { ...input.base, nodes: [seed(['old', 'new']), model()] };
    expect(compare({ ...input, base }).findings).toEqual([]);
  });

  it('keeps the same header, labels and correspondence in different packages independent', () => {
    const input = fixture();
    for (const [side, column] of [
      [input.base, 'old'],
      [input.head, 'new'],
    ] as const) {
      side.nodes = [seed([column]), seed([column], otherId), model(consumer, [seedId, otherId])];
      side.column_edges.push(edge(column, consumer, 'other', otherId));
    }
    input.renames.push(rename('old', 'new', otherId));
    input.base_classifications.push(label('old', 'label_a', otherId));
    input.head_classifications.push(label('new', 'label_a', otherId));
    expect(compare(input).findings.map((f) => [f.seed_id, f.witness])).toEqual([
      [seedId, [seedId + '.new', consumer + '.out']],
    ]);
    input.head.column_edges.shift();
    expect(compare(input).findings).toEqual([]);
  });

  it('diagnoses both directions of ambiguity and still compares independent renames', () => {
    const input = fixture();
    input.base.nodes = [seed(['old', 'a', 'b']), model()];
    input.head.nodes = [seed(['new', 'x', 'y']), model()];
    input.renames.push(rename('a', 'x'), rename('b', 'x'), rename('a', 'y'));
    input.base_classifications.push(label('a'), label('b'));
    input.base.column_edges.push(edge('a'), edge('b'));
    input.head.column_edges.push(edge('x'), edge('y'));
    const result = compare(input);
    expect(result.findings).toMatchObject([names]);
    expect(result.diagnostics).toEqual(
      [
        ['a', 'x'],
        ['a', 'y'],
        ['b', 'x'],
      ].map(([old_column_name, new_column_name]) => ({
        code: 'ambiguous-rename',
        seed_id: seedId,
        old_column_name,
        new_column_name,
      })),
    );
    input.renames.reverse();
    expect(compare(input)).toEqual(result);
  });

  it('requires the same direct consumer on both sides and chooses the first shortest edge', () => {
    const input = fixture();
    const second = 'model.alpha.a';
    const indirect = 'model.alpha.b';
    for (const [side, column, extra] of [
      [input.base, 'old', 'model.alpha.removed'],
      [input.head, 'new', 'model.alpha.added'],
    ] as const) {
      side.nodes.push(model(extra), model(second, [seedId, consumer]), model(indirect, [consumer]));
      side.column_edges.push(
        edge(column, extra),
        edge(column, second, 'z'),
        edge(column, second, 'a'),
        edge(column, second, 'a'),
        edge('out', indirect, 'out', consumer),
        edge('out', second, '0', consumer),
      );
    }
    const before = structuredClone(input);
    const result = compare(input);
    expect(input).toEqual(before);
    expect(result.findings.map((f) => [f.consumer_id, f.witness])).toEqual([
      [second, [seedId + '.new', second + '.a']],
      [consumer, [seedId + '.new', consumer + '.out']],
    ]);
    for (const side of [input.head, input.base]) {
      side.nodes.reverse();
      side.column_edges.reverse();
    }
    input.renames.push(rename());
    expect(compare(input)).toEqual(result);
    input.head.nodes = [seed(['new']), model(consumer, []), model(second, [])];
    input.head.column_edges = [];
    expect(compare(input).findings).toEqual([]);
  });

  it.each(['base', 'head'] as const)(
    'withholds claims for incomplete %s inventory or column lineage',
    (side) => {
      const input = fixture();
      input[side].complete = false;
      expect(compare(input)).toMatchObject({
        findings: [],
        diagnostics: [{ code: 'incomplete-inventory', side }],
      });
      input[side].complete = true;
      for (const edges of [[], [{ ...input[side].column_edges[0]!, resolved: false }]]) {
        input[side].column_edges = edges;
        expect(compare(input)).toMatchObject({
          findings: [],
          diagnostics: [{ code: 'incomplete-column-lineage', ...names }],
        });
      }
    },
  );

  it('keeps supported consumers when a second model only has evidence for a different column', () => {
    const input = fixture();
    const second = 'model.alpha.second';
    input.base.nodes.push(model(second));
    input.base.column_edges.push(edge('old', second));
    input.head.nodes = [seed(['new', 'other']), model(), model(second)];
    input.head.column_edges.push(edge('other', second));
    expect(compare(input)).toMatchObject({
      findings: [{ ...names, consumer_id: consumer }],
      diagnostics: [{ code: 'incomplete-column-lineage', ...names }],
    });
  });

  it('uses only identifier fields and ignores untrusted alternatives', () => {
    const input = fixture();
    const expected = compare(input);
    const extra = { note: 'synthetic_annotation' };
    const result = compare({
      ...input,
      renames: [
        { ...rename(), ...extra },
        { ...rename('old', 'other'), trusted: false },
      ],
      head: {
        ...input.head,
        nodes: input.head.nodes.map((node) => ({ ...node, ...extra })),
        column_edges: [{ ...edge('new'), ...extra }],
      },
    });
    expect(result).toEqual(expected);
  });

  it('withholds consumers with missing or dangling dependencies', () => {
    const input = fixture();
    for (const node of [
      { unique_id: consumer, resource_type: 'model' } as const,
      model(consumer, [seedId, 'model.alpha.absent']),
      model(consumer, []),
    ]) {
      const head = { ...input.head, nodes: [seed(['new']), node] };
      expect(compare({ ...input, head })).toMatchObject({
        findings: [],
        diagnostics: [{ code: 'incomplete-dependencies', side: 'head', consumer_id: consumer }],
      });
    }
  });

  it('rejects invalid records without echoing them or mutating inputs', () => {
    const input = fixture();
    const { head } = input;
    for (const change of [
      { head: { ...head, nodes: [...head.nodes, model()] } },
      { head: { ...head, nodes: [seed(['new', 'new']), model()] } },
      { head: { ...head, nodes: [seed(['new']), model(consumer, [seedId, seedId])] } },
      { head: { ...head, column_edges: [edge('new', seedId)] } },
      { head: { ...head, column_edges: [edge('new', 'model.alpha.absent')] } },
      { head: { ...head, column_edges: [edge('absent')] } },
      { head_classifications: [label('new', 'invalid id')] },
      { head_classifications: [label('new', 'a', consumer)] },
      { renames: [rename('old', 'x'.repeat(513))] },
      { renames: [rename('old', 'new', 'a/../b')] },
      { renames: [{ ...rename(), trusted: 'true' }] },
      { renames: [null] },
    ]) {
      const invalid = { ...input, ...change };
      const before = structuredClone(invalid);
      expect(() => compare(invalid as typeof input)).toThrow(
        /^invalid dbt seed label rename input$/,
      );
      expect(invalid).toEqual(before);
    }
  });

  it('bounds inventories, headers, renames, edges and total declarations before deduplication', () => {
    const input = fixture();
    const { head } = input;
    const base_classifications = Array.from({ length: 19999 }, () => label());
    expect(compare({ ...input, base_classifications }).findings).toHaveLength(1);
    for (const change of [
      { head_classifications: [label(), label()], base_classifications },
      { renames: Array.from({ length: 20001 }, () => rename()) },
      {
        head: {
          ...head,
          nodes: Array.from({ length: 5001 }, (_, i) => model('model.alpha.m' + i)),
        },
      },
      {
        head: {
          ...head,
          nodes: [seed(Array.from({ length: 20001 }, (_, i) => 'c' + i))],
          column_edges: [],
        },
      },
      { head: { ...head, column_edges: Array.from({ length: 20001 }, () => edge('new')) } },
      {
        head: {
          ...head,
          nodes: [
            seed(['new']),
            model(
              consumer,
              Array.from({ length: 20001 }, (_, i) => 'm' + i),
            ),
          ],
        },
      },
    ])
      expect(() => compare({ ...input, ...change })).toThrow();
  });
});
