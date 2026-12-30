import { describe, expect, it, vi } from 'vitest';
import { runSupplySnapshotBundle, type SupplySnapshotBundlePorts } from '../src/supply-snapshot.js';
import { normalizeSarif } from '../src/sarif.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

interface Observation {
  tool: 'osv-scanner' | 'trivy-filesystem';
  path: string;
  rule: string;
  line: number;
}
interface Case {
  id: string;
  changedFiles: { path: string; lines: { start: number; end: number }[] }[];
  reports: Record<string, Observation[]> | 'failed-osv';
  sbomAcknowledgment: 'valid' | 'mismatch';
  expected: Observation[];
  complete: boolean;
}
type Actual = Observation;

const corpus: Case[] = [
  {
    id: 'clean-dependency-snapshot',
    changedFiles: [],
    reports: {},
    sbomAcknowledgment: 'valid',
    expected: [],
    complete: true,
  },
  {
    id: 'changed-and-existing-dependency-findings',
    changedFiles: [
      { path: 'package.json', lines: [{ start: 3, end: 8 }] },
      { path: 'pnpm-lock.yaml', lines: [{ start: 40, end: 52 }] },
    ],
    reports: {
      'osv-scanner': [
        { tool: 'osv-scanner', path: 'pnpm-lock.yaml', rule: 'OSV-SYNTH-001', line: 45 },
        { tool: 'osv-scanner', path: 'pnpm-lock.yaml', rule: 'OSV-SYNTH-OLD', line: 9 },
      ],
      'trivy-filesystem': [
        { tool: 'trivy-filesystem', path: 'package.json', rule: 'TRIVY-SYNTH-002', line: 6 },
      ],
    },
    sbomAcknowledgment: 'valid',
    expected: [
      { tool: 'osv-scanner', path: 'pnpm-lock.yaml', rule: 'OSV-SYNTH-001', line: 45 },
      { tool: 'osv-scanner', path: 'pnpm-lock.yaml', rule: 'OSV-SYNTH-OLD', line: 9 },
      { tool: 'trivy-filesystem', path: 'package.json', rule: 'TRIVY-SYNTH-002', line: 6 },
    ],
    complete: true,
  },
  {
    id: 'failed-report-with-surviving-sibling',
    changedFiles: [{ path: 'package.json', lines: [{ start: 1, end: 10 }] }],
    reports: 'failed-osv',
    sbomAcknowledgment: 'valid',
    expected: [
      { tool: 'trivy-filesystem', path: 'package.json', rule: 'TRIVY-SYNTH-003', line: 8 },
    ],
    complete: false,
  },
  {
    id: 'failed-syft-acknowledgment',
    changedFiles: [{ path: 'pnpm-lock.yaml', lines: [{ start: 1, end: 20 }] }],
    reports: {
      'osv-scanner': [
        { tool: 'osv-scanner', path: 'pnpm-lock.yaml', rule: 'OSV-SYNTH-004', line: 12 },
      ],
      'trivy-filesystem': [],
    },
    sbomAcknowledgment: 'mismatch',
    expected: [{ tool: 'osv-scanner', path: 'pnpm-lock.yaml', rule: 'OSV-SYNTH-004', line: 12 }],
    complete: false,
  },
];

const snapshot = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const binding = {
  tenantId: snapshot.tenantId,
  reviewRunId: snapshot.reviewRunId,
  headSha: snapshot.headSha,
};

function sarif(tool: string, version: string, observations: Observation[]): Uint8Array {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: tool, version } },
          results: observations.map((item) => ({
            ruleId: item.rule,
            level: 'error',
            message: { text: `Synthetic ${item.rule}` },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: item.path },
                  region: { startLine: item.line },
                },
              },
            ],
          })),
        },
      ],
    }),
  );
}

function setup(testCase: Case) {
  const request = {
    reports: {
      pack: {
        schemaVersion: 1 as const,
        tools: {
          'osv-scanner': { version: '1.2.3', normalizer: 'sarif' as const },
          'trivy-filesystem': { version: '4.5.6', normalizer: 'sarif' as const },
        },
      },
      snapshot: { ...snapshot },
      expiresAt: '2030-01-01T00:00:00.000Z',
      changedFiles: testCase.changedFiles,
      tools: [
        {
          toolId: 'osv-scanner',
          version: '1.2.3',
          configurationRef: 'osv-config',
          binding: { ...binding, artifactId: '33333333-3333-3333-3333-333333333333' },
        },
        {
          toolId: 'trivy-filesystem',
          version: '4.5.6',
          configurationRef: 'trivy-config',
          binding: { ...binding, artifactId: '55555555-5555-5555-5555-555555555555' },
        },
      ],
    },
    sbom: {
      binding: { ...binding, artifactId: '66666666-6666-6666-6666-666666666666' },
      snapshot: { ...snapshot },
      tool: 'syft' as const,
      version: '1.2.3',
      configurationRef: 'syft-config',
    },
  };
  const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
    if (testCase.reports === 'failed-osv' && input.toolId === 'osv-scanner') {
      return { status: 'failed' };
    }
    const observations =
      testCase.reports === 'failed-osv'
        ? testCase.expected.filter((item) => item.tool === input.toolId)
        : (testCase.reports[input.toolId] ?? []);
    return {
      status: 'succeeded',
      report: sarif(input.toolId, input.version, observations),
    };
  });
  const ingest = vi.fn<ToolPackPorts['ingest']>(
    async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
  );
  const executeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['execute']>(async (input) => ({
    status: 'succeeded',
    identity: input.identity,
    bytes: Buffer.from('synthetic opaque SBOM bytes'),
  }));
  const storeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['store']>(async (input) => ({
    status: 'stored',
    identity:
      testCase.sbomAcknowledgment === 'mismatch'
        ? { ...input.identity, configurationRef: 'different-config' }
        : input.identity,
    sha256: input.sha256,
    byteLength: input.bytes.byteLength,
  }));
  return {
    request,
    ports: { reports: { execute, ingest }, sbom: { execute: executeSbom, store: storeSbom } },
    execute,
    ingest,
    executeSbom,
  };
}

function observations(result: Awaited<ReturnType<typeof runSupplySnapshotBundle>>): Actual[] {
  return result.reports.flatMap((report) => {
    if (report.status !== 'succeeded') return [];
    return report.evidence.results.map((finding) => ({
      tool: report.toolId as Actual['tool'],
      path: finding.path,
      rule: finding.ruleId,
      line: finding.startLine,
    }));
  });
}

function score(expected: Observation[], actual: Actual[]) {
  const remaining = [...actual];
  let matched = 0;
  for (const label of expected) {
    const index = remaining.findIndex(
      (item) =>
        item.tool === label.tool &&
        item.path === label.path &&
        item.rule === label.rule &&
        item.line === label.line,
    );
    if (index >= 0) {
      matched++;
      remaining.splice(index, 1);
    }
  }
  const extras = remaining.length;
  const misses = expected.length - matched;
  return {
    matched,
    extras,
    misses,
    precision: matched + extras ? matched / (matched + extras) : 1,
    recall: matched + misses ? matched / (matched + misses) : 1,
  };
}

describe('SupplyShield snapshot bundle synthetic replay corpus v1', () => {
  it('normalizes inert reports and scores independent tool, path, rule, and location labels', async () => {
    expect(corpus.map(({ id }) => id)).toEqual([
      'clean-dependency-snapshot',
      'changed-and-existing-dependency-findings',
      'failed-report-with-surviving-sibling',
      'failed-syft-acknowledgment',
    ]);
    const completeness: { id: string; complete: boolean }[] = [];
    const total = { matched: 0, extras: 0, misses: 0 };

    for (const testCase of corpus) {
      const s = setup(testCase);
      const result = await runSupplySnapshotBundle(s.request, s.ports);
      const actual = observations(result);
      const scoreResult = score(testCase.expected, actual);
      total.matched += scoreResult.matched;
      total.extras += scoreResult.extras;
      total.misses += scoreResult.misses;
      completeness.push({
        id: testCase.id,
        complete:
          result.reports.every((report) => report.status === 'succeeded') &&
          result.sbom.status === 'stored',
      });

      expect(scoreResult, testCase.id).toMatchObject({
        matched: testCase.expected.length,
        extras: 0,
        misses: 0,
      });
      expect(completeness.at(-1)?.complete, testCase.id).toBe(testCase.complete);
      expect(s.execute).toHaveBeenCalledTimes(2);
      expect(s.executeSbom).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(result)).not.toContain('synthetic opaque SBOM bytes');
    }

    expect(total).toEqual({ matched: 5, extras: 0, misses: 0 });
    expect({
      precision: total.matched / (total.matched + total.extras),
      recall: total.matched / (total.matched + total.misses),
    }).toEqual({ precision: 1, recall: 1 });
    expect(completeness.filter(({ complete }) => complete)).toHaveLength(2);
  });

  it('turns a perturbed independent label into one extra and one miss', () => {
    const testCase = corpus.find(({ id }) => id === 'changed-and-existing-dependency-findings')!;
    const changed = testCase.expected.map((item, index) =>
      index === 0 ? { ...item, rule: 'OSV-SYNTH-WRONG' } : item,
    );
    const measured = score(changed, testCase.expected);
    expect(measured).toMatchObject({
      matched: 2,
      extras: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
