import { describe, expect, it } from 'vitest';
import { splitFusionResults } from '../src/split-fusion-results.js';

const headSha = 'a'.repeat(40);
const finding = (id: string, agentId: string) => ({
  id,
  fingerprint: 'same-location',
  agentId,
  title: id,
  body: 'evidence',
  severity: 'high',
  evidenceLevel: 'static_tool',
  confidence: 0.9,
  file: 'src/example.ts',
  line: 4,
  status: 'open',
  headSha,
});
const input = () => ({
  members: ['agent-a', 'agent-b', 'agent-c', 'agent-d'],
  headSha,
  results: [
    { agentId: 'agent-b', status: 'success' },
    { agentId: 'agent-a', status: 'success' },
    { agentId: 'agent-c', status: 'failed' },
  ],
  findings: [
    { owner: 'agent-b', finding: finding('b1', 'agent-b') },
    { owner: 'agent-a', finding: finding('a1', 'agent-a') },
    { owner: 'agent-b', finding: finding('b2', 'agent-b') },
  ],
});

describe('splitFusionResults', () => {
  it('preserves membership and finding order, attribution, evidence, head and counts', () => {
    const source = input();
    const result = splitFusionResults(source);
    expect(result).toEqual([
      { agentId: 'agent-a', status: 'success', findings: [source.findings[1]!.finding], count: 1 },
      {
        agentId: 'agent-b',
        status: 'success',
        findings: [source.findings[0]!.finding, source.findings[2]!.finding],
        count: 2,
      },
      { agentId: 'agent-c', status: 'failed', findings: [], count: 0 },
      { agentId: 'agent-d', status: 'missing', findings: [], count: 0 },
    ]);
    expect(splitFusionResults(input())).toEqual(result);
    source.findings[0]!.finding.body = 'changed';
    expect(result[1]!.findings[0]!.body).toBe('evidence');
  });

  it('distinguishes explicit success without findings from missing and failure', () => {
    expect(
      splitFusionResults({
        members: ['aa', 'bb', 'cc'],
        headSha,
        results: [
          { agentId: 'aa', status: 'success' },
          { agentId: 'bb', status: 'failed' },
        ],
        findings: [],
      }).map(({ status, count }) => [status, count]),
    ).toEqual([
      ['success', 0],
      ['failed', 0],
      ['missing', 0],
    ]);
  });

  it.each([
    [
      'unknown owner',
      (x: ReturnType<typeof input>) => {
        x.findings[0]!.owner = 'unknown';
      },
    ],
    [
      'mismatched agent',
      (x: ReturnType<typeof input>) => {
        x.findings[0]!.finding.agentId = 'agent-a';
      },
    ],
    [
      'stale head',
      (x: ReturnType<typeof input>) => {
        x.findings[0]!.finding.headSha = 'b'.repeat(40);
      },
    ],
    [
      'invalid finding',
      (x: ReturnType<typeof input>) => {
        x.findings[0]!.finding.confidence = 2;
      },
    ],
    [
      'unknown result',
      (x: ReturnType<typeof input>) => {
        x.results[0]!.agentId = 'unknown';
      },
    ],
    [
      'duplicate result',
      (x: ReturnType<typeof input>) => {
        x.results.push({ ...x.results[0]! });
      },
    ],
    [
      'duplicate member',
      (x: ReturnType<typeof input>) => {
        x.members.push('agent-a');
      },
    ],
    [
      'failed member finding',
      (x: ReturnType<typeof input>) => {
        x.findings[0] = { owner: 'agent-c', finding: finding('c', 'agent-c') };
      },
    ],
    [
      'missing member finding',
      (x: ReturnType<typeof input>) => {
        x.findings[0] = { owner: 'agent-d', finding: finding('d', 'agent-d') };
      },
    ],
    [
      'invalid status',
      (x: ReturnType<typeof input>) => {
        x.results[0]!.status = 'missing';
      },
    ],
    [
      'invalid head',
      (x: ReturnType<typeof input>) => {
        x.headSha = 'abc';
      },
    ],
  ])('rejects %s without mutating input', (_name, mutate) => {
    const source = input();
    mutate(source);
    const before = structuredClone(source);
    expect(() => splitFusionResults(source)).toThrow();
    expect(source).toEqual(before);
  });
});
