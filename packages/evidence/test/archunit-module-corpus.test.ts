import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assessArchUnitModuleEvidence,
  type ArchUnitModuleSnapshot,
} from '../src/archunit-module-attribution.js';
import { normalizeJunit } from '../src/junit.js';

const corpus = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../../fixtures/evaluation/archunit-module-corpus-v1/corpus.json'),
    'utf8',
  ),
) as {
  version: number;
  rule: { classname: string; name: string };
  cases: Array<{
    id: string;
    head: string;
    headSha: string;
    expectedModule: string;
    complete: boolean;
    reports: Array<{ module: string; artifactId: string; status: 'failed' | 'passed' }>;
    label: {
      state: 'matched' | 'unmatched' | 'absent' | 'unknown';
      promote: boolean;
      matchedArtifactIds: string[];
    };
  }>;
};

const scopeFor = (headSha: string) => ({ installationId: 10, repositoryId: 20, headSha });

function report(
  scope: ReturnType<typeof scopeFor>,
  module: string,
  artifactId: string,
  status: 'failed' | 'passed',
) {
  const failure = status === 'failed' ? '<failure message="layer violation"/>' : '';
  const evidence = normalizeJunit(
    Buffer.from(
      `<testsuite><testcase classname="${corpus.rule.classname}" name="${corpus.rule.name}">${failure}</testcase></testsuite>`,
    ),
    { toolName: 'archunit', toolVersion: '1.3.0', tier: 1 },
    [],
  );
  return { ...scope, attribution: { module, artifactId }, evidence };
}

function replay(testCase: (typeof corpus.cases)[number], expectedModule = testCase.expectedModule) {
  const scope = scopeFor(testCase.headSha);
  const snapshot: ArchUnitModuleSnapshot = {
    scope,
    complete: testCase.complete,
    expectedModule,
    rule: corpus.rule,
    reports: testCase.reports.map((entry) =>
      report(scope, entry.module, entry.artifactId, entry.status),
    ),
  };
  return assessArchUnitModuleEvidence(snapshot);
}

function positiveKey(value: {
  caseId: string;
  module: string;
  classname: string;
  name: string;
  artifactIds: string[];
}): string {
  return JSON.stringify([
    value.caseId,
    value.module,
    value.classname,
    value.name,
    [...value.artifactIds].sort(),
  ]);
}

function score(labels: string[], observations: string[]) {
  const remaining = [...observations];
  let truePositives = 0;
  for (const label of labels) {
    const index = remaining.indexOf(label);
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = remaining.length;
  const misses = labels.length - truePositives;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator === 0 ? 1 : truePositives / precisionDenominator,
    recall: recallDenominator === 0 ? 1 : truePositives / recallDenominator,
  };
}

describe('ArchGuard module attribution corpus v1', () => {
  it('reports zero precision and recall when observations have no true positives', () => {
    expect(score(['expected-a', 'expected-b'], ['observed-a', 'observed-b'])).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 2,
      precision: 0,
      recall: 0,
    });
    expect(score([], ['unexpected'])).toMatchObject({ precision: 0, recall: 1 });
    expect(score(['missed'], [])).toMatchObject({ precision: 1, recall: 0 });
    expect(score([], [])).toMatchObject({ precision: 1, recall: 1 });
  });

  it('replays hand-labeled multi-module heads and scores promotions one to one', () => {
    expect(corpus.version).toBe(1);
    const labels: string[] = [];
    const observations: string[] = [];

    for (const testCase of corpus.cases) {
      const result = replay(testCase);
      expect(result.state, testCase.id).toBe(testCase.label.state);
      expect(result.evidenceLevel, testCase.id).toBe(
        testCase.label.promote ? 'test_reproduced' : null,
      );
      expect(result.module, testCase.id).toBe(testCase.expectedModule);
      expect([...result.matchedArtifactIds].sort(), testCase.id).toEqual(
        [...testCase.label.matchedArtifactIds].sort(),
      );

      if (testCase.label.promote) {
        labels.push(
          positiveKey({
            caseId: testCase.id,
            module: testCase.expectedModule,
            classname: corpus.rule.classname,
            name: corpus.rule.name,
            artifactIds: testCase.label.matchedArtifactIds,
          }),
        );
      }
      if (result.state === 'matched') {
        observations.push(
          positiveKey({
            caseId: testCase.id,
            module: result.module,
            classname: corpus.rule.classname,
            name: corpus.rule.name,
            artifactIds: [...result.matchedArtifactIds],
          }),
        );
      }
    }

    const measured = score(labels, observations);
    expect(measured).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const driftedLabels = [...labels];
    driftedLabels[0] = positiveKey({
      caseId: 'before-core-owns-failure',
      module: 'api',
      classname: corpus.rule.classname,
      name: corpus.rule.name,
      artifactIds: ['before-core'],
    });
    expect(score(driftedLabels, observations)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('changes the result when ownership swaps at a constant failure count and ignores report order', () => {
    const before = corpus.cases.find((entry) => entry.id === 'before-core-owns-failure')!;
    const moved = corpus.cases.find((entry) => entry.id === 'moved-api-owns-failure')!;
    expect(before.reports.filter((entry) => entry.status === 'failed')).toHaveLength(1);
    expect(moved.reports.filter((entry) => entry.status === 'failed')).toHaveLength(1);
    expect(replay(before).state).toBe('matched');
    expect(replay(moved).state).toBe('matched');
    expect(replay(moved, 'core').state).toBe('unmatched');

    const reversed = { ...moved, reports: [...moved.reports].reverse() };
    expect(replay(reversed)).toMatchObject({
      state: 'matched',
      module: 'api',
      matchedArtifactIds: ['moved-api'],
    });
  });
});
