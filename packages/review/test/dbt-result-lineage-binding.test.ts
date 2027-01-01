import { describe, expect, it } from 'vitest';
import { assessDataStewardDbtResultLineage } from '../src/dbt-result-lineage-binding.js';

const scope = { installationId: 3, repositoryId: 8, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const testA = 'test.project.unique_a';
const testB = 'test.project.unique_b';
const modelA = 'model.project.orders';
const modelB = 'model.project.customers';
const nodes: { uniqueId: string; resourceType: 'test' | 'model'; dependsOn: string[] }[] = [
  { uniqueId: testA, resourceType: 'test' as const, dependsOn: [modelA] },
  { uniqueId: testB, resourceType: 'test' as const, dependsOn: [modelB] },
  { uniqueId: modelA, resourceType: 'model' as const, dependsOn: [] },
  { uniqueId: modelB, resourceType: 'model' as const, dependsOn: [] },
];
const result = (id = testA, model = modelA, status: 'failed' | 'passed' = 'failed') => ({
  testUniqueId: id,
  testName: 'not_null_id',
  status,
  evidenceRef: `run:${id}`,
  attribution: { findingId: finding.id, testUniqueId: id, modelUniqueId: model },
});
const assess = (
  results: unknown[],
  manifestNodes = nodes,
  manifestComplete = true,
  complete = true,
) =>
  assessDataStewardDbtResultLineage(
    {
      scope,
      finding,
      complete,
      results,
      manifest: { complete: manifestComplete, nodes: manifestNodes },
    },
    scope,
  );

describe('DataSteward dbt result lineage binding', () => {
  it('confirms a uniquely matched failure using exact identity despite duplicate display names', () => {
    const output = assess([result(testA, modelA), result(testB, modelB, 'passed')]);
    expect(output).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: [`run:${testA}`],
      results: [
        {
          testUniqueId: testA,
          testName: 'not_null_id',
          modelUniqueId: modelA,
          disposition: 'reproduced',
        },
        {
          testUniqueId: testB,
          testName: 'not_null_id',
          modelUniqueId: modelB,
          disposition: 'passed',
        },
      ],
    });
    expect(output.card).toContain('independently associated');
    expect(output.summary).toBe(output.card);
  });

  it('does not bind a retargeted attribution or a same-name test to another model', () => {
    const output = assess([result(testA, modelB)]);
    expect(output.evidenceLevel).toBe('model_inferred');
    expect(output.evidenceRefs).toEqual([]);
    expect(output.results[0]).toMatchObject({
      testName: 'not_null_id',
      modelUniqueId: null,
      disposition: 'unrelated-result',
    });
    expect(output.card).toContain('no independently associated test and model pair');
  });

  it('reports absent results, missing lineage and ambiguous model dependencies separately', () => {
    expect(assess([]).card).toContain('No dbt CI evidence is available');
    const missing = assess(
      [result()],
      nodes.filter((node) => node.uniqueId !== testA),
    );
    expect(missing.evidenceLevel).toBe('model_inferred');
    expect(missing.results[0]!.disposition).toBe('lineage-unavailable');
    expect(missing.card).toContain('manifest lineage is missing');

    const ambiguousNodes = nodes.map((node) =>
      node.uniqueId === testA ? { ...node, dependsOn: [modelA, modelB] } : node,
    );
    const ambiguous = assess([result()], ambiguousNodes);
    expect(ambiguous.results[0]!.disposition).toBe('ambiguous-dependency');
    expect(ambiguous.card).toContain('ambiguous model dependencies');
    expect(ambiguous.evidenceRefs).toEqual([]);
  });

  it('keeps incomplete manifests and passing tests from raising the evidence level', () => {
    const incomplete = assess([result()], nodes, false);
    expect(incomplete.evidenceLevel).toBe('model_inferred');
    expect(incomplete.results[0]!.disposition).toBe('lineage-unavailable');
    expect(incomplete.card).toContain('manifest lineage is missing');
    const passing = assess([result(testA, modelA, 'passed')]);
    expect(passing.evidenceLevel).toBe('model_inferred');
    expect(passing.evidenceRefs).toEqual([]);
    expect(passing.results[0]!.disposition).toBe('passed');
  });

  it('rejects stale heads, malformed raw payloads and duplicate manifest identities', () => {
    expect(() =>
      assessDataStewardDbtResultLineage(
        {
          scope,
          finding: { ...finding, headSha: 'b'.repeat(40) },
          complete: true,
          results: [],
          manifest: { complete: true, nodes },
        },
        scope,
      ),
    ).toThrow('scope mismatch');
    expect(() => assess([{ ...result(), sampleRows: [{ customer: 'private' }] }])).toThrow(
      'Invalid DataSteward dbt result summary',
    );
    expect(() => assess([result()], [...nodes, nodes[0]!])).toThrow('Duplicate dbt manifest node');
  });
});
