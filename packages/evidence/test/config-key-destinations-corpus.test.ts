import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkHelmConfigKeyPathConflicts,
  type HelmConfigKeyPathConflictFinding,
  type HelmConfigKeyPathConflictInput,
  type HelmConfigKeyPathConflictResult,
} from '../src/helm-config-key-path-conflicts.js';

type Case = {
  id: string;
  input: HelmConfigKeyPathConflictInput;
  expected: HelmConfigKeyPathConflictResult;
};

type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/config-key-destinations-v1/corpus.json', import.meta.url),
);

const findingKey = (prId: string, finding: HelmConfigKeyPathConflictFinding) =>
  JSON.stringify([
    prId,
    finding.code,
    finding.scope,
    finding.workload.apiVersion,
    finding.workload.kind,
    finding.workload.namespace ?? null,
    finding.workload.name,
    finding.workload.source.templatePath,
    finding.workload.source.documentIndex,
    finding.volumeName,
    finding.volumeKind,
    finding.path,
    finding.entries.map((entry) => [
      entry.sourceKind,
      entry.sourceIndex,
      entry.configMapName,
      entry.key,
      entry.optional,
    ]),
    finding.evidenceLevel,
  ]);

function score(expected: readonly string[], actual: readonly string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('Helm ConfigMap key-to-path destinations corpus v1', () => {
  it('matches every independent label and responds to duplicates, drops, and sibling mismatches', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'direct-volume-conflict',
        'projected-source-conflict',
        'repeated-identical-mapping-clean',
        'separate-directories-clean',
        'separate-volumes-same-workload-clean',
        'sibling-workload-isolation',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];

    for (const item of corpus.cases) {
      const result = checkHelmConfigKeyPathConflicts(item.input);
      expect(result, item.id).toEqual(item.expected);

      const caseExpected = item.expected.conflicts.map((finding) => findingKey(item.id, finding));
      const caseActual = result.conflicts.map((finding) => findingKey(item.id, finding));
      const caseScore = score(caseExpected, caseActual);
      expect(caseScore.falsePositives, item.id).toBe(0);
      expect(caseScore.misses, item.id).toBe(0);
      expect(caseScore.truePositives, item.id).toBe(caseExpected.length);

      expected.push(...caseExpected);
      actual.push(...caseActual);
    }

    const baseline = score(expected, actual);
    console.info('ConfigMap key destination exact conflict scores', baseline);
    expect(baseline).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    expect(
      corpus.cases.find((item) => item.id === 'separate-directories-clean')?.expected.conflicts,
    ).toEqual([]);
    expect(
      corpus.cases.find((item) => item.id === 'repeated-identical-mapping-clean')?.expected
        .conflicts,
    ).toEqual([]);
    expect(
      corpus.cases.find((item) => item.id === 'separate-volumes-same-workload-clean')?.expected
        .conflicts,
    ).toEqual([]);

    // Injecting a duplicate finding lowers precision while keeping recall intact.
    const withDuplicate = [...actual, actual[0]!];
    expect(score(expected, withDuplicate)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 0.75,
      recall: 1,
    });

    // Dropping a true finding lowers recall while keeping precision intact.
    const withDrop = actual.slice(1);
    expect(score(expected, withDrop)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });

    // Injecting a duplicate and dropping a true result moves both metrics.
    const withDuplicateAndDrop = [actual[1]!, actual[1]!, actual[2]!];
    expect(score(expected, withDuplicateAndDrop)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });

    // Matching the same path and volume on a sibling workload earns no credit.
    const siblingCase = corpus.cases.find((item) => item.id === 'sibling-workload-isolation');
    const siblingFinding = siblingCase?.expected.conflicts[0];
    expect(siblingFinding).toBeDefined();
    const wrongWorkload: HelmConfigKeyPathConflictFinding = {
      ...siblingFinding!,
      workload: {
        ...siblingFinding!.workload,
        name: 'worker',
        source: { templatePath: 'templates/worker-deployment.yaml', documentIndex: 0 },
      },
    };
    const siblingActual = actual.map((entry) =>
      entry === findingKey('sibling-workload-isolation', siblingFinding!)
        ? findingKey('sibling-workload-isolation', wrongWorkload)
        : entry,
    );
    expect(score(expected, siblingActual)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
