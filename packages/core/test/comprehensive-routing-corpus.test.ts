import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AgentManifestV1Schema } from '../src/agent.js';
import { runComprehensiveSmoke, type Specialist } from '../src/comprehensive-workflow-smoke.js';
import { selectSpecialistCandidates } from '../src/specialist-applicability.js';

const template: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-comprehensive-v1.json', import.meta.url),
    'utf8',
  ),
);

function manifest(key: string, signal: string) {
  return AgentManifestV1Schema.parse({
    schemaVersion: 1,
    key,
    name: `${key} fixture specialist`,
    version: '1.0.0',
    scope: `Synthetic ${signal} review evidence`,
    disciplines: [signal],
    applicability: { paths: ['**/*'], languages: [], changeSignals: [signal] },
    evidenceByTier: { '0': [], '1': [], '2': [] },
    rubricRef: { key: `${key}-rubric`, version: '1.0.0' },
    interviewRubricRef: null,
    severityMap: {},
    budgetWeight: 1,
    budget: { maxTurns: 1, maxInputTokens: 100, maxOutputTokens: 100, timeoutMs: 30000 },
    fusion: { eligible: false, attribution: 'per-agent' },
    defaultPreset: { key: 'comprehensive', version: '1.0.0' },
    workflowRef: { key: 'comprehensive-flow', version: '1.0.0' },
    outputs: [`${key}-report`],
  });
}

const manifests = [
  manifest('security', 'auth-security'),
  manifest('source', 'source'),
  manifest('docs', 'documentation'),
  manifest('database', 'database'),
];
const descriptor = (agent: string, evidence: string): Specialist => ({
  agent,
  manifestVersion: '1.0.0',
  timeoutMs: 30000,
  maxCostMicrousd: 100000,
  evidence: [evidence],
});
const pinned = new Map([
  ['security', descriptor('security', 'security-evidence')],
  ['source', descriptor('source', 'source-evidence')],
  ['docs', descriptor('docs', 'docs-evidence')],
  ['database', descriptor('database', 'database-evidence')],
]);
const mandatoryOnly = descriptor('policy', 'policy-evidence');
const mandatoryOverlap = pinned.get('security')!;

describe('comprehensive routing corpus', () => {
  it.each([
    {
      name: 'narrow documentation change',
      paths: ['docs/guide.md'],
      selected: ['docs'],
      expected: ['docs', 'policy', 'security'],
    },
    {
      name: 'change crossing security and source disciplines',
      paths: ['src/auth/token.ts'],
      selected: ['security', 'source'],
      expected: ['policy', 'security', 'source'],
    },
    {
      name: 'missing paths retain broad optional coverage',
      paths: undefined,
      selected: ['database', 'docs', 'security', 'source'],
      expected: ['database', 'docs', 'policy', 'security', 'source'],
    },
  ])('$name', async ({ paths, selected, expected }) => {
    const candidateKeys = selectSpecialistCandidates(manifests, paths);
    expect(candidateKeys).toEqual(selected);
    const applicable = candidateKeys.map((key) => pinned.get(key)!);
    const calls: string[] = [];
    const result = await runComprehensiveSmoke(
      template,
      applicable,
      [mandatoryOnly, mandatoryOverlap],
      async (agent) => {
        calls.push(agent.agent);
        return agent.evidence;
      },
    );

    expect(calls).toEqual(expected);
    expect(new Set(calls).size).toBe(calls.length);
    expect(result.status).toBe('succeeded');
    expect(result.trace).toEqual([
      'start',
      'route',
      'branch',
      ...expected.map((key) => `agent-${key}`),
      'finish',
    ]);
    expect(result.ledger.records.filter(({ nodeId }) => nodeId.startsWith('agent-'))).toHaveLength(
      expected.length,
    );
    expect(result.replay).toEqual({
      ready: [],
      completed: [
        ...expected.map((key) => `agent-${key}`),
        'branch',
        'finish',
        'route',
        'start',
      ].sort(),
      waiting: [],
      prevented: [],
    });
  });

  it('fails closed for missing required evidence and evidence belonging to another agent', async () => {
    const applicable = [pinned.get('security')!, pinned.get('source')!];
    for (const handler of [
      async (agent: Specialist) => (agent.agent === 'security' ? [] : agent.evidence),
      async (agent: Specialist) =>
        agent.agent === 'security' ? ['source-evidence'] : agent.evidence,
    ]) {
      let calls = 0;
      const result = await runComprehensiveSmoke(
        template,
        applicable,
        [mandatoryOnly],
        async (agent) => {
          calls++;
          return handler(agent);
        },
      );
      expect(calls).toBe(3);
      expect(result.status).toBe('failed');
      expect(
        result.ledger.records.filter(
          ({ nodeId, status }) => nodeId.startsWith('agent-') && status === 'failed',
        ),
      ).toHaveLength(1);
      expect(result.replay).toEqual({
        ready: [],
        completed: ['agent-policy', 'agent-security', 'agent-source', 'branch', 'route', 'start'],
        waiting: [],
        prevented: ['finish'],
      });
      expect(result.trace).not.toContain('finish');
    }
  });
});
