import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { matchChange, indexChangedLines } from '../src/changed-lines.js';
import { runPipelinePackReports } from '../src/pipeline-pack.js';
import { normalizeSarif, type NormalizedSarif } from '../src/sarif.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

const toolVersions = { actionlint: '1.7.7', zizmor: '1.12.1', hadolint: '2.12.0' } as const;
type Tool = keyof typeof toolVersions;
interface Label {
  tool: Tool;
  rule: string;
  path: string;
  line: number;
  change: 'changed_line' | 'changed_file';
}
interface FailureLabel {
  tool: Tool;
  reason: string;
}
interface Case {
  id: string;
  revision: string;
  changedFiles: { path: string; lines: { start: number; end: number }[] }[];
  reports: Record<Tool, string | { status: 'failed' }>;
  expected: Label[];
  expectedFailures: FailureLabel[];
}
type Observation = Label;

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/pipeline-guard-baseline-v1/', import.meta.url),
);
const expectedFiles = [
  'docker-seeded.json',
  'mixed-report-failure.json',
  'workflow-corrected.json',
  'workflow-seeded.json',
];
const tools = Object.keys(toolVersions) as Tool[];
const artifactIds = [
  '33333333-3333-3333-3333-333333333333',
  '55555555-5555-5555-5555-555555555555',
  '66666666-6666-6666-6666-666666666666',
];

function same(left: object, right: object): boolean {
  return (
    JSON.stringify(Object.entries(left).sort()) === JSON.stringify(Object.entries(right).sort())
  );
}

function score(actual: readonly Label[], labels: readonly Label[]) {
  const remaining = [...labels];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => same(item, label));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : labels.length === 0 ? 1 : null,
    recall: labels.length ? truePositives / labels.length : actual.length === 0 ? 1 : null,
  };
}

function loadCases(): Case[] {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  expect(files).toEqual(expectedFiles);
  const cases = files.map(
    (name) => JSON.parse(readFileSync(`${directory}/${name}`, 'utf8')) as Case,
  );
  expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
  expect(cases.map(({ revision }) => revision).every(Boolean)).toBe(true);
  return cases;
}

function portsFor(item: Case) {
  const execute = vi.fn<ToolPackPorts['execute']>(async ({ toolId }) => {
    const report = item.reports[toolId as Tool];
    return report === undefined || typeof report !== 'string'
      ? { status: 'failed' }
      : { status: 'succeeded', report: Buffer.from(report, 'utf8') };
  });
  const ingest = vi.fn<ToolPackPorts['ingest']>(
    async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
  );
  return { execute, ingest };
}

async function replay(item: Case) {
  const ports = portsFor(item);
  const binding = {
    tenantId: '11111111-1111-1111-1111-111111111111',
    reviewRunId: '22222222-2222-2222-2222-222222222222',
    headSha: 'a'.repeat(40),
  };
  const snapshot = {
    ...binding,
    snapshotId: '44444444-4444-4444-4444-444444444444',
    contentHash: 'b'.repeat(64),
  };
  const result = await runPipelinePackReports(
    {
      pack: {
        schemaVersion: 1,
        tools: Object.fromEntries(
          tools.map((tool) => [tool, { version: toolVersions[tool], normalizer: 'sarif' }]),
        ),
      },
      snapshot,
      expiresAt: '2030-01-01T00:00:00.000Z',
      changedFiles: item.changedFiles,
      tools: tools.map((tool, index) => ({
        toolId: tool,
        version: toolVersions[tool],
        configurationRef: `pipeline-guard-${tool}`,
        binding: {
          ...binding,
          artifactId: artifactIds[index]!,
        },
      })),
    },
    ports,
  );
  const observed: Observation[] = [];
  for (const outcome of result) {
    if (outcome.status !== 'succeeded') continue;
    const evidence = outcome.evidence as unknown as NormalizedSarif;
    const changes = indexChangedLines(item.changedFiles);
    for (const finding of evidence.results) {
      observed.push({
        tool: outcome.toolId as Tool,
        rule: finding.ruleId,
        path: finding.path,
        line: finding.startLine,
        change: matchChange(changes, finding.path, finding.startLine) as Label['change'],
      });
    }
  }
  const failures = result
    .filter((outcome) => outcome.status === 'failed')
    .map((outcome) => ({ tool: outcome.toolId as Tool, reason: outcome.reason }));
  return { observed, failures, result, ports };
}

describe('PipelineGuard baseline corpus v1', () => {
  it('replays every pinned report and matches independent finding and failure labels', async () => {
    const observedAll: Label[] = [];
    const labelsAll: Label[] = [];
    for (const item of loadCases()) {
      const replayed = await replay(item);
      const findings = score(replayed.observed, item.expected);
      expect(findings.extras, `${item.id}: extra findings`).toBe(0);
      expect(findings.misses, `${item.id}: missed findings`).toBe(0);
      expect(replayed.failures, `${item.id}: report failures`).toEqual(item.expectedFailures);
      observedAll.push(...replayed.observed);
      labelsAll.push(...item.expected);
      console.info(`${item.id}: ${JSON.stringify(findings)}`);
    }
    const totals = score(observedAll, labelsAll);
    console.info(`overall: ${JSON.stringify(totals)}`);
    expect(totals).toEqual({ truePositives: 5, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('keeps a failed report visible beside usable sibling evidence', async () => {
    const item = loadCases().find(({ id }) => id === 'mixed-report-failure')!;
    const replayed = await replay(item);
    expect(replayed.result).toMatchObject([
      { toolId: 'actionlint', status: 'succeeded' },
      { toolId: 'zizmor', status: 'failed', reason: 'execution_failed' },
      { toolId: 'hadolint', status: 'succeeded' },
    ]);
    expect(replayed.observed).toHaveLength(2);
    expect(replayed.failures).toEqual([{ tool: 'zizmor', reason: 'execution_failed' }]);
    expect(replayed.ports.ingest).toHaveBeenCalledTimes(2);
  });

  it('rejects missing cases and proves a changed label fails exact one-to-one scoring', async () => {
    const cases = loadCases();
    expect(cases.map(({ id }) => id)).toEqual([
      'docker-seeded',
      'mixed-report-failure',
      'workflow-corrected',
      'workflow-seeded',
    ]);
    const item = cases.find(({ id }) => id === 'workflow-seeded')!;
    const replayed = await replay(item);
    expect(replayed.observed).toHaveLength(2);
    const perturbed = [{ ...item.expected[0]!, line: 999 }];
    expect(score([replayed.observed[0]!], perturbed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
