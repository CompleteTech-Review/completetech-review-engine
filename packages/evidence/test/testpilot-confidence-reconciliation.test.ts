import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessTestpilotJointCoverage } from '../src/testpilot-joint-coverage.js';
import type { LineMapBinding } from '../src/testpilot-line-map.js';
import type { ExpectedTestShard, TestCoverageShard } from '../src/testpilot-report-shards.js';
import { buildTestpilotShardCoverageConfidence } from '../src/testpilot-shard-coverage-confidence.js';

interface FixtureShard {
  testId: string;
  executionId: string;
  shardId: string;
  format: 'lcov' | 'cobertura-xml';
  content: string;
}
interface Label {
  path: string;
  line: number;
  complete: string[];
  partial: string[];
}
interface Corpus {
  version: number;
  binding: LineMapBinding;
  changedFiles: { path: string; lines: { start: number; end: number }[] }[];
  inventory: { testId: string; executionId: string; shardId: string }[];
  initialShards: FixtureShard[];
  lateShard: FixtureShard;
  labels: {
    initialCompleteSupport: Label[];
    final: Label[];
    uncovered: { path: string; line: number }[];
    notInstrumented: { path: string; line: number }[];
  };
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/testpilot-confidence-reconciliation-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function makeShard(shard: FixtureShard): TestCoverageShard {
  return {
    binding: corpus.binding,
    testId: shard.testId,
    executionId: shard.executionId,
    shardId: shard.shardId,
    attribution: 'per-test',
    format: shard.format,
    provenance,
    bytes: Buffer.from(shard.content),
  };
}

function expandReports(joint: ReturnType<typeof assessTestpilotJointCoverage>): Label[] {
  const lines: Label[] = [];
  for (const file of joint.files) {
    for (const range of file.completeCovered) {
      for (let line = range.start; line <= range.end; line++) {
        lines.push({
          path: file.path,
          line,
          complete: range.tests.map(({ testId }) => testId),
          partial: range.partialTests.map(({ testId }) => testId),
        });
      }
    }
    for (const range of file.partialOnly) {
      for (let line = range.start; line <= range.end; line++)
        lines.push({
          path: file.path,
          line,
          complete: [],
          partial: range.tests.map(({ testId }) => testId),
        });
    }
  }
  return lines.sort(compareLabel);
}

function expandConfidence(
  result: ReturnType<typeof buildTestpilotShardCoverageConfidence>,
): Label[] {
  const lines: Label[] = [];
  for (const file of result.files) {
    for (const range of file.ranges) {
      for (let line = range.start; line <= range.end; line++)
        lines.push({
          path: file.path,
          line,
          complete: [...range.completeTestIds],
          partial: [...range.incompleteTestIds],
        });
    }
  }
  return lines.sort(compareLabel);
}

function compareLabel(a: Label, b: Label): number {
  return a.path.localeCompare(b.path) || a.line - b.line;
}

function noHit(
  joint: ReturnType<typeof assessTestpilotJointCoverage>,
  kind: 'uncovered' | 'notInstrumented',
) {
  return joint.files
    .flatMap((file) =>
      file.noReportedHit[kind].flatMap(({ start, end }) =>
        Array.from({ length: end - start + 1 }, (_, offset) => ({
          path: file.path,
          line: start + offset,
        })),
      ),
    )
    .sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
}

function replay(shards: readonly TestCoverageShard[]) {
  const expected: ExpectedTestShard[] = corpus.inventory.map((entry) => ({
    binding: corpus.binding,
    ...entry,
  }));
  return {
    joint: assessTestpilotJointCoverage(corpus.binding, corpus.changedFiles, expected, shards),
    confidence: buildTestpilotShardCoverageConfidence(
      corpus.binding,
      corpus.changedFiles,
      expected,
      shards,
    ),
  };
}

describe('TestPilot joint coverage and shard confidence reconciliation', () => {
  it('replays identical inventories against hand labels and reconciles expanded line contributors', () => {
    expect(corpus.version).toBe(1);
    const first = makeShard(corpus.initialShards[0]!);
    const initial = replay([
      first,
      makeShard(corpus.initialShards[1]!),
      makeShard(corpus.initialShards[0]!),
    ]);
    expect(initial.joint.complete).toBe(false);
    expect(initial.joint.missing).toEqual([
      { testId: 'checkout-unit', executionId: 'run-checkout', shardId: 'part-2' },
    ]);
    expect(initial.confidence.evidenceLevel).toBe('model_inferred');
    expect(expandReports(initial.joint)).toEqual(expandConfidence(initial.confidence));
    expect(expandReports(initial.joint).filter(({ complete }) => complete.length > 0)).toEqual(
      corpus.labels.initialCompleteSupport,
    );

    const final = replay([
      first,
      makeShard(corpus.initialShards[1]!),
      makeShard(corpus.lateShard),
      makeShard(corpus.initialShards[0]!),
    ]);
    const jointLines = expandReports(final.joint);
    const confidenceLines = expandConfidence(final.confidence);
    expect(final.joint.complete).toBe(true);
    expect(final.confidence.evidenceLevel).toBe('model_inferred');
    expect(jointLines).toEqual(confidenceLines);
    expect(jointLines).toEqual(corpus.labels.final);
    expect(noHit(final.joint, 'uncovered')).toEqual(corpus.labels.uncovered);
    expect(noHit(final.joint, 'notInstrumented')).toEqual(corpus.labels.notInstrumented);
    expect(final.joint.summary.completeCoveredLines).toBe(
      initial.joint.summary.completeCoveredLines + 2,
    );
    expect(final.confidence.summary.coveredLines).toBe(initial.confidence.summary.coveredLines);

    const expectedSupport = new Set(corpus.labels.final.map(({ path, line }) => `${path}:${line}`));
    const observedSupport = new Set(
      jointLines
        .filter(({ complete }) => complete.length > 0)
        .map(({ path, line }) => `${path}:${line}`),
    );
    const truePositive = [...observedSupport].filter((key) => expectedSupport.has(key)).length;
    const falsePositive = [...observedSupport].filter((key) => !expectedSupport.has(key)).length;
    const falseNegative = [...expectedSupport].filter((key) => !observedSupport.has(key)).length;
    expect({
      precision: truePositive / (truePositive + falsePositive),
      recall: truePositive / (truePositive + falseNegative),
    }).toEqual({ precision: 1, recall: 1 });

    const swapped = jointLines.map((label) =>
      label.path === 'src/checkout.ts' && label.line === 1
        ? { ...label, complete: ['shared-unit'] }
        : label,
    );
    expect(swapped.length).toBe(jointLines.length);
    expect(
      swapped.reduce((sum, label) => sum + label.complete.length + label.partial.length, 0),
    ).toBe(
      jointLines.reduce((sum, label) => sum + label.complete.length + label.partial.length, 0),
    );
    expect(swapped).not.toEqual(corpus.labels.final);
  });
});
