import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { runPipelinePackReports } from '../src/pipeline-pack.js';
import { normalizeSarif, type NormalizedSarif } from '../src/sarif.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

const versions = { actionlint: '1.7.7', zizmor: '1.12.1', hadolint: '2.12.0' } as const;
type Tool = keyof typeof versions;
interface Label {
  tool: Tool;
  version: string;
  artifactId: string;
  rule: string;
  path: string;
  line: number;
  severity: NormalizedSarif['results'][number]['severity'];
}
interface Case {
  id: string;
  changedFiles: { path: string; lines: { start: number; end: number }[] }[];
  reports: Partial<Record<Tool, string>>;
  rejectedTools: Tool[];
  expectedStatuses: Record<Tool, string>;
  expected: Label[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/pipeline-pack-outcome-corpus-v1/', import.meta.url),
);
const expectedFiles = [
  'clean-and-defective.json',
  'ingestion-rejection.json',
  'invalid-driver-version.json',
  'missing-sibling.json',
];
const tools = Object.keys(versions) as Tool[];
const artifactIds: Record<Tool, string> = {
  actionlint: '33333333-3333-3333-3333-333333333333',
  zizmor: '55555555-5555-5555-5555-555555555555',
  hadolint: '66666666-6666-6666-6666-666666666666',
};

function score(actual: readonly Label[], labels: readonly Label[]) {
  const remaining = [...labels];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => JSON.stringify(item) === JSON.stringify(label));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : labels.length === 0 ? 1 : null,
    recall: labels.length ? truePositives / labels.length : actual.length === 0 ? 1 : null,
  };
}

function loadCases(): Case[] {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  expect(files).toEqual(expectedFiles);
  return files.map((name) => JSON.parse(readFileSync(`${directory}/${name}`, 'utf8')) as Case);
}

async function replay(item: Case) {
  const execute = vi.fn<ToolPackPorts['execute']>(async ({ toolId }) => {
    const report = item.reports[toolId as Tool];
    return report === undefined
      ? { status: 'failed' }
      : { status: 'succeeded', report: Buffer.from(report, 'utf8') };
  });
  const ingest = vi.fn<ToolPackPorts['ingest']>(async (input) => {
    if (item.rejectedTools.includes(input.provenance.toolName as Tool)) throw new Error('rejected');
    return normalizeSarif(input.sarif!, input.provenance) as never;
  });
  const binding = {
    tenantId: '11111111-1111-1111-1111-111111111111',
    reviewRunId: '22222222-2222-2222-2222-222222222222',
    headSha: 'a'.repeat(40),
  };
  const result = await runPipelinePackReports(
    {
      pack: {
        schemaVersion: 1,
        tools: Object.fromEntries(
          tools.map((tool) => [tool, { version: versions[tool], normalizer: 'sarif' }]),
        ),
      },
      snapshot: {
        ...binding,
        snapshotId: '44444444-4444-4444-4444-444444444444',
        contentHash: 'b'.repeat(64),
      },
      expiresAt: '2030-01-01T00:00:00.000Z',
      changedFiles: item.changedFiles,
      tools: tools.map((tool) => ({
        toolId: tool,
        version: versions[tool],
        configurationRef: `pipeline-corpus-${tool}`,
        binding: { ...binding, artifactId: artifactIds[tool] },
      })),
    },
    { execute, ingest },
  );
  const observed: Label[] = [];
  for (const outcome of result) {
    if (outcome.status !== 'succeeded') continue;
    const evidence = outcome.evidence as unknown as NormalizedSarif;
    expect(evidence).toMatchObject({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      tool: { name: outcome.toolId, version: versions[outcome.toolId as Tool] },
    });
    expect(outcome.receipt).toMatchObject({
      toolId: outcome.toolId,
      version: versions[outcome.toolId as Tool],
      normalizer: 'sarif',
      snapshot: { snapshotId: '44444444-4444-4444-4444-444444444444' },
    });
    for (const finding of evidence.results) {
      observed.push({
        tool: outcome.toolId as Tool,
        version: versions[outcome.toolId as Tool],
        artifactId: artifactIds[outcome.toolId as Tool],
        rule: finding.ruleId,
        path: finding.path,
        line: finding.startLine,
        severity: finding.severity,
      });
    }
  }
  return { observed, result, execute, ingest };
}

describe('PipelineGuard pipeline pack outcome corpus v1', () => {
  it('scores normalized findings against independent tool, artifact, location and severity labels', async () => {
    const actual: Label[] = [];
    const expected: Label[] = [];
    for (const item of loadCases()) {
      const replayed = await replay(item);
      expect(
        Object.fromEntries(replayed.result.map(({ toolId, status }) => [toolId, status])),
      ).toEqual(item.expectedStatuses);
      expect(score(replayed.observed, item.expected)).toMatchObject({ extras: 0, misses: 0 });
      actual.push(...replayed.observed);
      expected.push(...item.expected);
    }
    expect(score(actual, expected)).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps missing, invalid-version and rejected reports failed while retaining valid siblings', async () => {
    for (const id of ['invalid-driver-version', 'missing-sibling', 'ingestion-rejection']) {
      const item = loadCases().find((candidate) => candidate.id === id)!;
      const replayed = await replay(item);
      const failed = replayed.result.filter((outcome) => outcome.status === 'failed');
      expect(failed.length).toBeGreaterThan(0);
      expect(
        replayed.result.filter((outcome) => outcome.status === 'succeeded').length,
      ).toBeGreaterThan(0);
      expect(replayed.ingest.mock.calls.length).toBeGreaterThan(0);
    }
    const missing = await replay(loadCases().find(({ id }) => id === 'missing-sibling')!);
    expect(missing.result).toMatchObject([
      { toolId: 'actionlint', status: 'succeeded' },
      { toolId: 'zizmor', status: 'failed', reason: 'execution_failed' },
      { toolId: 'hadolint', status: 'succeeded' },
    ]);
    expect(missing.observed).toHaveLength(1);
  });

  it('does not interpret a missing report as a clean observation', async () => {
    const item = loadCases().find(({ id }) => id === 'missing-sibling')!;
    const replayed = await replay(item);
    const absent = replayed.result.find(({ toolId }) => toolId === 'zizmor');
    expect(absent).toMatchObject({ status: 'failed', reason: 'execution_failed' });
    expect(replayed.ingest.mock.calls.map(([input]) => input.provenance.toolName)).not.toContain(
      'zizmor',
    );
    expect(replayed.result.filter((outcome) => outcome.status === 'succeeded')).toHaveLength(2);
  });
});
