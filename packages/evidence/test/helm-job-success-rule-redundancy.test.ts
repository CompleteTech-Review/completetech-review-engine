import { describe, expect, it } from 'vitest';
import { inspectHelmJobSuccessRuleRedundancy } from '../src/helm-job-success-rule-redundancy.js';

const chart = { name: 'shop', version: '1.0.0' };
const resource = (kind: string, name: string, documentIndex = 0) => ({
  documentIndex,
  apiVersion: 'batch/v1',
  kind,
  name,
  namespace: 'demo',
});
const job = (
  documentIndex: number,
  completionMode: unknown,
  completions: unknown,
  rules: unknown,
) => ({
  templatePath: `templates/job-${documentIndex}.yaml`,
  documentIndex,
  completionMode,
  completions,
  successPolicy: { rules },
});
const run = (jobs: ReturnType<typeof job>[]) =>
  inspectHelmJobSuccessRuleRedundancy({
    inventory: {
      chart,
      renderRevision: 'render-1',
      completeness: 'complete',
      templates: jobs.map((item) => ({
        path: item.templatePath,
        documents: [resource('Job', `job-${item.documentIndex}`, item.documentIndex)],
      })),
      validation: { chart, renderRevision: 'render-1', report: [] },
    },
    documents: jobs,
  });

const expand = (spec: string | undefined, completions: number): number[] => {
  if (spec === undefined) return Array.from({ length: completions }, (_, i) => i);
  const set = new Set<number>();
  for (const part of spec.split(',')) {
    const [a, b] = part.split('-');
    const start = Number(a);
    const end = b === undefined ? start : Number(b);
    for (let i = start; i <= end; i += 1) set.add(i);
  }
  return [...set].sort((x, y) => x - y);
};

const isSubsumedByEnumeration = (
  completions: number,
  earlier: { succeededIndexes?: string; succeededCount?: number },
  later: { succeededIndexes?: string; succeededCount?: number },
): boolean => {
  const earlierSet = new Set(expand(earlier.succeededIndexes, completions));
  const laterSet = new Set(expand(later.succeededIndexes, completions));
  const earlierNeed = earlier.succeededCount ?? earlierSet.size;
  const laterNeed = later.succeededCount ?? laterSet.size;
  const totalMasks = 1 << completions;
  for (let mask = 0; mask < totalMasks; mask += 1) {
    let inLater = 0;
    let inEarlier = 0;
    for (let i = 0; i < completions; i += 1) {
      if ((mask & (1 << i)) === 0) continue;
      if (laterSet.has(i)) inLater += 1;
      if (earlierSet.has(i)) inEarlier += 1;
    }
    if (inLater >= laterNeed && inEarlier < earlierNeed) return false;
  }
  return true;
};

describe('Helm Job success rule redundancy', () => {
  it('detects identical rules including unsorted and overlapping representations', () => {
    const result = run([
      job(0, 'Indexed', 10, [
        { succeededIndexes: '0-2,2-4', succeededCount: 3 },
        { succeededIndexes: '4,1-3,0', succeededCount: 3 },
      ]),
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.redundantRules).toEqual([
      {
        location: { templatePath: 'templates/job-0.yaml', documentIndex: 0 },
        earlierRuleIndex: 0,
        laterRuleIndex: 1,
        earlierRequiredCount: 3,
        laterRequiredCount: 3,
        earlierIndexCount: 5,
        laterIndexCount: 5,
        overlapCount: 5,
        earlierOnlyCount: 0,
        laterOnlyCount: 0,
        forcedOverlapCount: 3,
      },
    ]);
  });

  it('detects strict containment by subset range and by stricter count', () => {
    const result = run([
      job(0, 'Indexed', 10, [
        { succeededIndexes: '0-5', succeededCount: 3 },
        { succeededIndexes: '1-4', succeededCount: 3 },
        { succeededIndexes: '0-5', succeededCount: 4 },
        { succeededIndexes: '0-5' },
      ]),
    ]);
    expect(
      result.redundantRules.map((item) => [
        item.earlierRuleIndex,
        item.laterRuleIndex,
        item.forcedOverlapCount,
      ]),
    ).toEqual([
      [0, 1, 3],
      [0, 2, 4],
      [0, 3, 6],
    ]);
  });

  it('does not flag disjoint ranges', () => {
    const result = run([
      job(0, 'Indexed', 10, [
        { succeededIndexes: '0-2', succeededCount: 1 },
        { succeededIndexes: '3-5', succeededCount: 3 },
      ]),
    ]);
    expect(result.redundantRules).toEqual([]);
  });

  it('detects partial overlap that forces satisfaction of the earlier rule', () => {
    const result = run([
      job(0, 'Indexed', 10, [
        { succeededIndexes: '0-3', succeededCount: 2 },
        { succeededIndexes: '2-5', succeededCount: 4 },
      ]),
    ]);
    expect(result.redundantRules).toEqual([
      {
        location: { templatePath: 'templates/job-0.yaml', documentIndex: 0 },
        earlierRuleIndex: 0,
        laterRuleIndex: 1,
        earlierRequiredCount: 2,
        laterRequiredCount: 4,
        earlierIndexCount: 4,
        laterIndexCount: 4,
        overlapCount: 2,
        earlierOnlyCount: 2,
        laterOnlyCount: 2,
        forcedOverlapCount: 2,
      },
    ]);
  });

  it('does not flag a partial overlap with a one-index counterexample', () => {
    const result = run([
      job(0, 'Indexed', 10, [
        { succeededIndexes: '0-3', succeededCount: 2 },
        { succeededIndexes: '2-5', succeededCount: 3 },
      ]),
    ]);
    expect(result.redundantRules).toEqual([]);
    expect(
      isSubsumedByEnumeration(
        6,
        { succeededIndexes: '0-3', succeededCount: 2 },
        { succeededIndexes: '2-5', succeededCount: 3 },
      ),
    ).toBe(false);
  });

  it('handles omitted succeededIndexes as the full completions domain', () => {
    const result = run([
      job(0, 'Indexed', 6, [{ succeededIndexes: '0-2', succeededCount: 1 }, { succeededCount: 4 }]),
    ]);
    expect(result.redundantRules).toEqual([
      {
        location: { templatePath: 'templates/job-0.yaml', documentIndex: 0 },
        earlierRuleIndex: 0,
        laterRuleIndex: 1,
        earlierRequiredCount: 1,
        laterRequiredCount: 4,
        earlierIndexCount: 3,
        laterIndexCount: 6,
        overlapCount: 3,
        earlierOnlyCount: 0,
        laterOnlyCount: 3,
        forcedOverlapCount: 1,
      },
    ]);
  });

  it('handles huge sparse ranges without expanding indexes', () => {
    const result = run([
      job(0, 'Indexed', 1_000_000_000, [
        { succeededIndexes: '0-99999999,500000000-600000000', succeededCount: 50_000_000 },
        { succeededIndexes: '50000000-99999999,500000000-550000000', succeededCount: 60_000_000 },
        {
          succeededIndexes: '0-99999999,999999999',
          succeededCount: 100_000_000,
        },
      ]),
    ]);
    expect(result.redundantRules.map((item) => item.laterRuleIndex)).toEqual([1, 2]);
    expect(result.redundantRules[0]?.forcedOverlapCount).toBe(60_000_000);
    expect(result.redundantRules[1]?.laterOnlyCount).toBe(1);
    expect(result.redundantRules[1]?.forcedOverlapCount).toBe(99_999_999);
  });

  it('ignores invalid, infeasible, and unresolved rules while keeping valid comparisons', () => {
    const result = run([
      job(0, 'Indexed', 6, [
        { succeededIndexes: '0-2,bad', succeededCount: 1 },
        { succeededIndexes: '0-9', succeededCount: 1 },
        { succeededIndexes: '0-2', succeededCount: 4 },
        {},
        { succeededIndexes: '0-3', succeededCount: 2 },
        { succeededIndexes: '1-3', succeededCount: 2 },
      ]),
    ]);
    expect(
      result.redundantRules.map((item) => [item.earlierRuleIndex, item.laterRuleIndex]),
    ).toEqual([[4, 5]]);
    expect(result.unresolved.map((item) => item.code)).toEqual([
      'unsupported-index-set',
      'empty-rule',
    ]);
  });

  it('keeps non-indexed jobs out and reports incomplete renders as unresolved', () => {
    const nonIndexed = run([
      job(0, 'NonIndexed', 5, [{ succeededCount: 2 }, { succeededCount: 3 }]),
    ]);
    expect(nonIndexed.redundantRules).toEqual([]);

    const incomplete = inspectHelmJobSuccessRuleRedundancy({
      inventory: {
        chart,
        renderRevision: 'render-1',
        completeness: 'failed',
        templates: [],
        validation: { chart, renderRevision: 'render-1', report: [] },
      },
      documents: [],
    });
    expect(incomplete.redundantRules).toEqual([]);
    expect(incomplete.unresolved).toEqual([{ code: 'render-unavailable' }]);
  });

  it('matches brute-force subset enumeration across small domains', () => {
    const completions = 5;
    const specs: (string | undefined)[] = [undefined, '0-1', '1-3', '2-4', '0,2,4', '3-4'];
    const rules: { succeededIndexes?: string; succeededCount?: number }[] = [];
    for (const spec of specs) {
      const size = expand(spec, completions).length;
      rules.push({ ...(spec !== undefined ? { succeededIndexes: spec } : {}), succeededCount: 1 });
      if (size >= 2) {
        rules.push({
          ...(spec !== undefined ? { succeededIndexes: spec } : {}),
          succeededCount: Math.min(size, 2),
        });
      }
      if (spec !== undefined) {
        rules.push({ succeededIndexes: spec });
      }
    }

    const result = run([job(0, 'Indexed', completions, rules)]);
    const reported = new Map(
      result.redundantRules.map((item) => [item.laterRuleIndex, item.earlierRuleIndex]),
    );

    for (let laterIndex = 0; laterIndex < rules.length; laterIndex += 1) {
      const expectedEarlier = Array.from({ length: laterIndex }, (_, i) => i).find((earlierIndex) =>
        isSubsumedByEnumeration(completions, rules[earlierIndex]!, rules[laterIndex]!),
      );
      expect(reported.get(laterIndex)).toBe(expectedEarlier);
    }
  });
});
