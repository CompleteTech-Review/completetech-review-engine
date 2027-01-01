import { describe, expect, it } from 'vitest';
import { assessTestpilotSuiteWithdrawalImpact } from '../src/testpilot-suite-withdrawal-impact.js';
import { NormalizationError } from '../src/sarif.js';
import type { LineMapBinding } from '../src/testpilot-line-map.js';
import type { ExpectedTestShard, TestCoverageShard } from '../src/testpilot-report-shards.js';

const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const expected = (testId: string, executionId: string, shardId = 's1'): ExpectedTestShard => ({
  binding,
  testId,
  executionId,
  shardId,
});
const shard = (testId: string, executionId: string, data: string): TestCoverageShard => ({
  binding,
  testId,
  executionId,
  shardId: 's1',
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(data),
});
const change = [{ path: 'a.ts', lines: [{ start: 1, end: 8 }] }];
const member = (suiteId: string, testId: string, executionId: string) => ({
  suiteId,
  testId,
  executionId,
});

describe('TestPilot suite withdrawal impact', () => {
  it('withdraws overlapping suite members together and separates partial and empty remnants', () => {
    const result = assessTestpilotSuiteWithdrawalImpact(
      binding,
      change,
      [expected('same', 'run-a'), expected('same', 'run-b'), expected('outside', 'run-c')],
      [
        shard('same', 'run-a', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:4,1\nend_of_record\n'),
        shard('same', 'run-b', 'SF:a.ts\nDA:2,1\nDA:3,1\nDA:5,1\nend_of_record\n'),
        shard('outside', 'run-c', 'SF:a.ts\nDA:4,1\nDA:6,1\nend_of_record\n'),
      ],
      [
        member('suite-x', 'same', 'run-a'),
        member('suite-x', 'same', 'run-b'),
        member('other', 'outside', 'run-c'),
      ],
      'suite-x',
    );
    expect(result.files[0]?.losses).toEqual([
      { start: 1, end: 3, remainingCoverage: 'none' },
      { start: 5, end: 5, remainingCoverage: 'none' },
    ]);
    expect(result.files[0]?.preExisting).toEqual({
      uncovered: [],
      notInstrumented: [{ start: 7, end: 8 }],
    });
  });

  it('leaves a complete outside witness and reports partial shard remnants', () => {
    const result = assessTestpilotSuiteWithdrawalImpact(
      binding,
      change,
      [
        expected('suite', 'e1'),
        expected('partial', 'e2'),
        expected('witness', 'e3'),
        expected('partial', 'e2', 's2'),
      ],
      [
        shard('suite', 'e1', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nend_of_record\n'),
        shard('partial', 'e2', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:4,1\nend_of_record\n'),
        shard('witness', 'e3', 'SF:a.ts\nDA:3,1\nend_of_record\n'),
      ],
      [
        member('selected', 'suite', 'e1'),
        member('other', 'partial', 'e2'),
        member('other', 'witness', 'e3'),
      ],
      'selected',
    );
    expect(result.files[0]?.losses).toEqual([{ start: 1, end: 2, remainingCoverage: 'partial' }]);
    expect(result.complete).toBe(false);
  });

  it('rejects duplicate, missing, and unknown membership entries', () => {
    const args = [
      binding,
      change,
      [expected('t', 'e')],
      [shard('t', 'e', 'SF:a.ts\nDA:1,1\nend_of_record\n')],
    ] as const;
    expect(() =>
      assessTestpilotSuiteWithdrawalImpact(
        ...args,
        [member('x', 't', 'e'), member('y', 't', 'e')],
        'x',
      ),
    ).toThrow(NormalizationError);
    expect(() => assessTestpilotSuiteWithdrawalImpact(...args, [], 'x')).toThrow(
      NormalizationError,
    );
    expect(() =>
      assessTestpilotSuiteWithdrawalImpact(...args, [member('x', 'unknown', 'e')], 'x'),
    ).toThrow(NormalizationError);
  });
});

it('scores fixture precision and recall by file and affected line', async () => {
  const { readFile } = await import('node:fs/promises');
  const corpus = JSON.parse(
    await readFile(
      new URL(
        '../../../fixtures/evaluation/testpilot-suite-withdrawal-impact-v1/corpus.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as {
    cases: {
      predicted: { path: string; line: number; loss: string }[];
      labels: { path: string; line: number; loss: string }[];
    }[];
  };
  const key = (item: { path: string; line: number; loss: string }) =>
    `${item.path}:${item.line}:${item.loss}`;
  let truePositive = 0;
  let predictedCount = 0;
  let labelCount = 0;
  for (const fixture of corpus.cases) {
    const predicted = new Set(fixture.predicted.map(key));
    const labels = new Set(fixture.labels.map(key));
    truePositive += [...predicted].filter((item) => labels.has(item)).length;
    predictedCount += predicted.size;
    labelCount += labels.size;
  }
  expect({ precision: truePositive / predictedCount, recall: truePositive / labelCount }).toEqual({
    precision: 1,
    recall: 1,
  });
});
