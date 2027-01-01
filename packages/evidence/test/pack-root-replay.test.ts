import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import {
  normalizeCoverage,
  type CoverageFormat,
  type NormalizedCoverage,
} from '../src/coverage.js';
import { normalizeJunit, type NormalizedJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';
import {
  runToolPackReport,
  type ToolPackExecution,
  type ToolPackPorts,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const configDigest = 'a'.repeat(64);
const blobDigest = 'b'.repeat(64);
const checkoutA = '/work/checkout-a';
const checkoutB = '/work/checkout-b';
const encoder = new TextEncoder();

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type CheckoutRun = {
  runId: string;
  headSha: string;
  snapshotId: string;
  artifactId: string;
  changedLine: number;
};

const runA: CheckoutRun = {
  runId: '22222222-2222-2222-2222-222222222222',
  headSha: 'c'.repeat(40),
  snapshotId: '44444444-4444-4444-4444-444444444444',
  artifactId: '33333333-3333-3333-3333-333333333333',
  changedLine: 5,
};

const runB: CheckoutRun = {
  runId: '77777777-7777-7777-7777-777777777777',
  headSha: 'd'.repeat(40),
  snapshotId: '88888888-8888-8888-8888-888888888888',
  artifactId: '99999999-9999-9999-9999-999999999999',
  changedLine: 12,
};

function makeRequest(
  toolId: string,
  normalizer: 'junit' | CoverageFormat,
  run: CheckoutRun,
): ToolPackRequest {
  const version = '1.0.0';
  return {
    pack: {
      schemaVersion: 1,
      tools: { [toolId]: { version, normalizer } },
    },
    toolId,
    version,
    configurationRef: 'trusted-config-ref',
    snapshot: {
      tenantId,
      reviewRunId: run.runId,
      headSha: run.headSha,
      snapshotId: run.snapshotId,
      contentHash: blobDigest,
    },
    binding: {
      tenantId,
      reviewRunId: run.runId,
      artifactId: run.artifactId,
      headSha: run.headSha,
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [
      { path: 'src/service.ts', lines: [{ start: run.changedLine, end: run.changedLine }] },
    ],
  };
}

function junitBytes(filePath: string): Uint8Array {
  return encoder.encode(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<testsuite name="service" tests="1" failures="1" errors="0" skipped="0">',
      `  <testcase classname="Service" name="rejects empty input" file="${filePath}" line="12">`,
      '    <failure message="assertion failed">boom</failure>',
      '  </testcase>',
      '</testsuite>',
    ].join('\n'),
  );
}

function coverageBytes(format: CoverageFormat, filePath: string): Uint8Array {
  if (format === 'lcov') {
    return encoder.encode(
      ['TN:', `SF:${filePath}`, 'DA:5,1', 'DA:12,0', 'LF:2', 'LH:1', 'end_of_record', ''].join(
        '\n',
      ),
    );
  }
  return encoder.encode(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<coverage lines-valid="2" lines-covered="1" line-rate="0.5">',
      '  <packages>',
      '    <package name="service" line-rate="0.5">',
      '      <classes>',
      `        <class name="service" filename="${filePath}" line-rate="0.5">`,
      '          <lines>',
      '            <line number="5" hits="1" />',
      '            <line number="12" hits="0" />',
      '          </lines>',
      '        </class>',
      '      </classes>',
      '    </package>',
      '  </packages>',
      '</coverage>',
    ].join('\n'),
  );
}

function createHarness<T>(
  normalize: (input: IngestInput) => T,
  executeImpl: ToolPackPorts['execute'],
) {
  const store = new MemoryToolResultStore(1024 * 1024);
  const executions: ToolPackExecution[] = [];
  const execute: ToolPackPorts['execute'] = vi.fn(async (input, signal) => {
    executions.push(input);
    return executeImpl(input, signal);
  });
  const cachedExecute = createCachedToolPackExecutor({
    store,
    resolveDigests: (input) => ({
      configDigest,
      blobDigest: input.snapshot.contentHash,
    }),
    execute,
  });
  const ingested: Array<{ input: IngestInput; normalized: T }> = [];
  const ingest = vi.fn(async (input: IngestInput) => {
    const normalized = normalize(input);
    ingested.push({ input, normalized });
    return normalized as never;
  });
  const run = (request: ToolPackRequest) =>
    runToolPackReport(request, { execute: cachedExecute, ingest });
  return { store, executions, execute, ingested, ingest, run };
}

function normalizeJunitPort(input: IngestInput): NormalizedJunit {
  if (!input.report || input.report.kind !== 'junit') throw new Error('expected junit report');
  return normalizeJunit(
    input.report.bytes,
    input.provenance,
    input.report.changedFiles,
    input.report.options,
  );
}

function normalizeCoveragePort(input: IngestInput): NormalizedCoverage {
  if (!input.report || input.report.kind !== 'coverage')
    throw new Error('expected coverage report');
  return normalizeCoverage(
    input.report.bytes,
    input.provenance,
    input.report.changedFiles,
    input.report.options,
  );
}

describe('pack root replay isolation', () => {
  describe('junit', () => {
    it('re-executes reports carrying repositoryRoot and strips only each checkout prefix', async () => {
      const outputs = [
        {
          status: 'succeeded' as const,
          report: junitBytes(`${checkoutA}/src/service.ts`),
          repositoryRoot: checkoutA,
        },
        {
          status: 'succeeded' as const,
          report: junitBytes(`${checkoutB}/src/service.ts`),
          repositoryRoot: checkoutB,
        },
      ];
      let call = 0;
      const harness = createHarness(normalizeJunitPort, async () => outputs[call++]!);

      const firstReq = makeRequest('junit-runner', 'junit', runA);
      const secondReq = makeRequest('junit-runner', 'junit', runB);

      const first = await harness.run(firstReq);
      const second = await harness.run(secondReq);

      expect(harness.execute).toHaveBeenCalledTimes(2);
      expect(harness.ingest).toHaveBeenCalledTimes(2);
      expect(harness.store.metrics('junit-runner')).toEqual({
        hits: 0,
        misses: 2,
        evictions: 0,
      });
      expect(harness.store.bytesUsed).toBe(0);

      expect(harness.ingested.map(({ input }) => input.report?.options)).toEqual([
        { repositoryRoot: checkoutA },
        { repositoryRoot: checkoutB },
      ]);
      expect(harness.ingested.map(({ normalized }) => normalized.testCases[0]?.path)).toEqual([
        'src/service.ts',
        'src/service.ts',
      ]);
      expect(harness.ingested.map(({ normalized }) => normalized.testCases[0]?.change)).toEqual([
        'changed_file',
        'changed_line',
      ]);
      expect(
        harness.ingested.map(({ normalized }) => normalized.summary.failingOnChangedLines),
      ).toEqual([0, 1]);

      expect(first.receipt).toMatchObject({
        toolId: 'junit-runner',
        version: '1.0.0',
        normalizer: 'junit',
        configurationRef: 'trusted-config-ref',
        snapshot: firstReq.snapshot,
      });
      expect(second.receipt).toMatchObject({
        toolId: 'junit-runner',
        version: '1.0.0',
        normalizer: 'junit',
        configurationRef: 'trusted-config-ref',
        snapshot: secondReq.snapshot,
      });
      expect(harness.ingested.map(({ input }) => input.toolPack)).toEqual([
        first.receipt,
        second.receipt,
      ]);
    });

    it('rejects a foreign absolute path against the invocation repositoryRoot', async () => {
      const harness = createHarness(normalizeJunitPort, async () => ({
        status: 'succeeded' as const,
        report: junitBytes(`${checkoutA}/src/service.ts`),
        repositoryRoot: checkoutB,
      }));

      await expect(harness.run(makeRequest('junit-runner', 'junit', runB))).rejects.toMatchObject({
        name: 'NormalizationError',
        reason: 'invalid_junit',
      });
      expect(harness.execute).toHaveBeenCalledTimes(1);
      expect(harness.store.metrics('junit-runner')).toEqual({
        hits: 0,
        misses: 1,
        evictions: 0,
      });
      expect(harness.store.bytesUsed).toBe(0);
    });

    it('reuses relative JUnit reports across changed head ranges', async () => {
      const relativeReport = junitBytes('src/service.ts');
      const harness = createHarness(normalizeJunitPort, async () => ({
        status: 'succeeded' as const,
        report: relativeReport,
      }));

      const firstReq = makeRequest('junit-runner', 'junit', runA);
      const secondReq = makeRequest('junit-runner', 'junit', runB);

      const first = await harness.run(firstReq);
      const second = await harness.run(secondReq);

      expect(harness.execute).toHaveBeenCalledTimes(1);
      expect(harness.ingest).toHaveBeenCalledTimes(2);
      expect(harness.store.metrics('junit-runner')).toEqual({
        hits: 1,
        misses: 1,
        evictions: 0,
      });
      expect(harness.store.bytesUsed).toBe(relativeReport.byteLength);

      expect(harness.ingested.map(({ input }) => input.report?.options)).toEqual([{}, {}]);
      expect(harness.ingested.map(({ normalized }) => normalized.testCases[0]?.path)).toEqual([
        'src/service.ts',
        'src/service.ts',
      ]);
      expect(harness.ingested.map(({ normalized }) => normalized.testCases[0]?.change)).toEqual([
        'changed_file',
        'changed_line',
      ]);
      expect(
        harness.ingested.map(({ normalized }) => normalized.summary.failingOnChangedLines),
      ).toEqual([0, 1]);
      expect(harness.ingested.map(({ input }) => input.toolPack)).toEqual([
        first.receipt,
        second.receipt,
      ]);
      expect(first.receipt.snapshot).toEqual(firstReq.snapshot);
      expect(second.receipt.snapshot).toEqual(secondReq.snapshot);
    });
  });

  describe.each(['lcov', 'cobertura-xml'] as const)('coverage (%s)', (format) => {
    const toolId = format === 'lcov' ? 'lcov-coverage' : 'cobertura-coverage';

    it('re-executes reports carrying repositoryRoot and strips only each checkout prefix', async () => {
      const outputs = [
        {
          status: 'succeeded' as const,
          report: coverageBytes(format, `${checkoutA}/src/service.ts`),
          repositoryRoot: checkoutA,
        },
        {
          status: 'succeeded' as const,
          report: coverageBytes(format, `${checkoutB}/src/service.ts`),
          repositoryRoot: checkoutB,
        },
      ];
      let call = 0;
      const harness = createHarness(normalizeCoveragePort, async () => outputs[call++]!);

      const firstReq = makeRequest(toolId, format, runA);
      const secondReq = makeRequest(toolId, format, runB);

      const first = await harness.run(firstReq);
      const second = await harness.run(secondReq);

      expect(harness.execute).toHaveBeenCalledTimes(2);
      expect(harness.ingest).toHaveBeenCalledTimes(2);
      expect(harness.store.metrics(toolId)).toEqual({
        hits: 0,
        misses: 2,
        evictions: 0,
      });
      expect(harness.store.bytesUsed).toBe(0);

      expect(harness.ingested.map(({ input }) => input.report?.options)).toEqual([
        { repositoryRoot: checkoutA, format },
        { repositoryRoot: checkoutB, format },
      ]);
      expect(harness.ingested.map(({ normalized }) => normalized.files[0]?.path)).toEqual([
        'src/service.ts',
        'src/service.ts',
      ]);
      expect(harness.ingested.map(({ normalized }) => normalized.summary)).toEqual([
        {
          reportedFiles: 1,
          changedLines: 1,
          changedLinesCovered: 1,
          changedLinesUncovered: 0,
          changedLinesNotInstrumented: 0,
        },
        {
          reportedFiles: 1,
          changedLines: 1,
          changedLinesCovered: 0,
          changedLinesUncovered: 1,
          changedLinesNotInstrumented: 0,
        },
      ]);

      expect(harness.ingested.map(({ input }) => input.toolPack)).toEqual([
        first.receipt,
        second.receipt,
      ]);
      expect(first.receipt.snapshot).toEqual(firstReq.snapshot);
      expect(second.receipt.snapshot).toEqual(secondReq.snapshot);
    });

    it('rejects a foreign absolute path against the invocation repositoryRoot', async () => {
      const harness = createHarness(normalizeCoveragePort, async () => ({
        status: 'succeeded' as const,
        report: coverageBytes(format, `${checkoutA}/src/service.ts`),
        repositoryRoot: checkoutB,
      }));

      let caught: unknown;
      try {
        await harness.run(makeRequest(toolId, format, runB));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(NormalizationError);
      expect(caught).toMatchObject({ reason: 'invalid_coverage' });

      expect(harness.execute).toHaveBeenCalledTimes(1);
      expect(harness.store.metrics(toolId)).toEqual({
        hits: 0,
        misses: 1,
        evictions: 0,
      });
      expect(harness.store.bytesUsed).toBe(0);
    });

    it('reuses relative coverage reports across changed head ranges', async () => {
      const relativeReport = coverageBytes(format, 'src/service.ts');
      const harness = createHarness(normalizeCoveragePort, async () => ({
        status: 'succeeded' as const,
        report: relativeReport,
      }));

      const firstReq = makeRequest(toolId, format, runA);
      const secondReq = makeRequest(toolId, format, runB);

      const first = await harness.run(firstReq);
      const second = await harness.run(secondReq);

      expect(harness.execute).toHaveBeenCalledTimes(1);
      expect(harness.ingest).toHaveBeenCalledTimes(2);
      expect(harness.store.metrics(toolId)).toEqual({
        hits: 1,
        misses: 1,
        evictions: 0,
      });
      expect(harness.store.bytesUsed).toBe(relativeReport.byteLength);

      expect(harness.ingested.map(({ input }) => input.report?.options)).toEqual([
        { format },
        { format },
      ]);
      expect(harness.ingested.map(({ normalized }) => normalized.files[0]?.path)).toEqual([
        'src/service.ts',
        'src/service.ts',
      ]);
      expect(harness.ingested.map(({ normalized }) => normalized.summary)).toEqual([
        {
          reportedFiles: 1,
          changedLines: 1,
          changedLinesCovered: 1,
          changedLinesUncovered: 0,
          changedLinesNotInstrumented: 0,
        },
        {
          reportedFiles: 1,
          changedLines: 1,
          changedLinesCovered: 0,
          changedLinesUncovered: 1,
          changedLinesNotInstrumented: 0,
        },
      ]);
      expect(harness.ingested.map(({ input }) => input.toolPack)).toEqual([
        first.receipt,
        second.receipt,
      ]);
      expect(first.receipt.snapshot).toEqual(firstReq.snapshot);
      expect(second.receipt.snapshot).toEqual(secondReq.snapshot);
    });
  });
});
