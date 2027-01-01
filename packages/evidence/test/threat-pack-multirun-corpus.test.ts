import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { normalizeSarif, type NormalizedSarif } from '../src/sarif.js';
import { runThreatPack, type ThreatPackPorts } from '../src/threat-pack.js';
import type { EvidenceRuntime } from '../src/runtime.js';

type Tool = 'semgrep' | 'gitleaks';
type Severity = NormalizedSarif['results'][number]['severity'];
interface Label {
  readonly tool: Tool;
  readonly ruleId: string;
  readonly path: string;
  readonly line: number;
  readonly severity: Severity;
}
interface Case {
  readonly id: string;
  readonly configuration: 'repository' | 'platform';
  readonly semgrep: string;
  readonly gitleaks: string;
  readonly labels: readonly Label[];
}
interface Corpus {
  readonly version: number;
  readonly packVersions: Readonly<Record<Tool, string>>;
  readonly cases: readonly Case[];
  readonly resultLimitCase: { readonly firstRunResults: number; readonly lastRunResults: number };
}
type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type Sarif = { version: '2.1.0'; runs: Record<string, unknown>[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/threat-pack-multirun-corpus-v1.json', import.meta.url),
);
const tenantId = '11111111-1111-1111-1111-111111111111';
const tools: readonly Tool[] = ['semgrep', 'gitleaks'];
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function result(ruleId: string, path: string, line: number, level: string) {
  return {
    ruleId,
    level,
    message: { text: `Synthetic ${ruleId}` },
    locations: [
      { physicalLocation: { artifactLocation: { uri: path }, region: { startLine: line } } },
    ],
  };
}

function run(tool: Tool, version: string, results: Record<string, unknown>[] = []) {
  return { tool: { driver: { name: tool, version } }, results };
}

function validReport(tool: Tool): Sarif {
  const entries =
    tool === 'semgrep'
      ? [
          result('shared.rule', 'src/alpha.ts', 4, 'error'),
          result('shared.rule', 'src/beta.ts', 8, 'warning'),
        ]
      : [
          result('secret.detected', 'config/app.yml', 12, 'note'),
          result('secret.detected', 'src/credentials.ts', 19, 'none'),
        ];
  return {
    version: '2.1.0',
    runs: [run(tool, corpus.packVersions[tool]), run(tool, corpus.packVersions[tool], entries)],
  };
}

function reportFor(item: Case, tool: Tool): Sarif {
  const variant = item[tool];
  const normal = validReport(tool);
  if (variant === 'valid') return normal;
  if (variant === 'late-version-mismatch') {
    normal.runs.push(run(tool, '9.9.9', [result('late.rule', 'src/late.ts', 31, 'error')]));
    return normal;
  }
  if (variant === 'unsupported-location') {
    return {
      version: '2.1.0',
      runs: [
        run(tool, corpus.packVersions[tool]),
        run(tool, corpus.packVersions[tool], [result('bad.path', '../outside', 2, 'error')]),
      ],
    };
  }
  const { firstRunResults, lastRunResults } = corpus.resultLimitCase;
  const filler = result('limit.rule', 'src/limit.ts', 1, 'warning');
  return {
    version: '2.1.0',
    runs: [
      run(
        tool,
        corpus.packVersions[tool],
        Array.from({ length: firstRunResults }, () => filler),
      ),
      run(
        tool,
        corpus.packVersions[tool],
        Array.from({ length: lastRunResults }, () => filler),
      ),
    ],
  };
}

function request(item: Case, index: number) {
  const runId = `22222222-2222-2222-2222-${String(index + 1).padStart(12, '0')}`;
  const headSha = 'a'.repeat(40);
  const binding = (artifactId: string) => ({ tenantId, reviewRunId: runId, artifactId, headSha });
  return {
    pack: {
      schemaVersion: 1 as const,
      tools: {
        semgrep: { version: corpus.packVersions.semgrep, normalizer: 'sarif' as const },
        gitleaks: { version: corpus.packVersions.gitleaks, normalizer: 'sarif' as const },
      },
    },
    versions: corpus.packVersions,
    snapshot: {
      tenantId,
      reviewRunId: runId,
      headSha,
      snapshotId: `33333333-3333-3333-3333-${String(index + 1).padStart(12, '0')}`,
      contentHash: 'b'.repeat(64),
    },
    repositoryIdentity:
      item.configuration === 'platform'
        ? { baseRepositoryId: '1', headRepositoryId: '2' }
        : { baseRepositoryId: '1', headRepositoryId: '1' },
    repositoryConfigRef: 'repo-config-v1',
    platformConfigRef: 'platform-config-v1',
    bindings: {
      semgrep: binding(`44444444-4444-4444-4444-${String(index + 1).padStart(12, '0')}`),
      gitleaks: binding(`55555555-5555-5555-5555-${String(index + 1).padStart(12, '0')}`),
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [],
  };
}

function key(label: Label) {
  return JSON.stringify([label.tool, label.ruleId, label.path, label.line, label.severity]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(key(item));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ThreatSentinel multi-run SARIF corpus', () => {
  it('admits complete valid artifacts and rejects every invalid artifact atomically through runThreatPack', async () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'valid-multirun',
      'late-driver-version-mismatch',
      'unsupported-location',
      'cumulative-result-limit',
    ]);
    expect(corpus.resultLimitCase.firstRunResults + corpus.resultLimitCase.lastRunResults).toBe(
      2001,
    );
    const expected: Label[] = [];
    const actual: Label[] = [];

    for (const [index, item] of corpus.cases.entries()) {
      const persisted: { tool: Tool; evidence: NormalizedSarif }[] = [];
      const ingest = vi.fn(async (input: IngestInput) => {
        const evidence = normalizeSarif(input.sarif!, input.provenance);
        persisted.push({ tool: input.provenance.toolName as Tool, evidence });
        return evidence as never;
      });
      const execute = vi.fn(async (input: Parameters<ThreatPackPorts['execute']>[0]) => ({
        status: 'succeeded' as const,
        report: Buffer.from(JSON.stringify(reportFor(item, input.toolId as Tool))),
      }));
      const result = await runThreatPack(request(item, index), { execute, ingest });
      expect(result.status, item.id).toBe(
        item.semgrep === 'valid' && item.gitleaks === 'valid' ? 'complete' : 'partial',
      );
      expect(execute.mock.calls.map(([input]) => input.configuration.source)).toEqual([
        item.configuration,
        item.configuration,
      ]);

      if (result.status === 'unavailable')
        throw new Error(`Unexpected unavailable: ${result.reason}`);
      for (const tool of tools) {
        const valid = item[tool] === 'valid';
        expect(result.reports[tool].status, `${item.id} ${tool}`).toBe(
          valid ? 'succeeded' : 'failed',
        );
        if (!valid)
          expect(result.reports[tool]).toMatchObject({
            status: 'failed',
            reason: 'ingestion_failed',
          });
        expect(persisted.filter((record) => record.tool === tool)).toHaveLength(valid ? 1 : 0);
      }
      for (const record of persisted) {
        expect(record.evidence).toMatchObject({
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          tier: 0,
          tool: { name: record.tool, version: corpus.packVersions[record.tool] },
        });
        const observations = record.evidence.results.map((entry) => ({
          tool: record.tool,
          ruleId: entry.ruleId,
          path: entry.path,
          line: entry.startLine,
          severity: entry.severity,
        }));
        actual.push(...observations);
      }
      expected.push(...item.labels);
    }

    expect(expected).toHaveLength(10);
    expect(score(expected, actual)).toEqual({
      truePositives: 10,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });
});
