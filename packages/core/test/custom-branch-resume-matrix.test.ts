import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runCustomWorkflowSmoke } from '../src/custom-workflow-smoke.js';
import { WorkflowDocumentSchema, type WorkflowNode } from '../src/workflow-document.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';

const example = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(
      new URL('../../../docs/examples/workflow-custom-v1.json', import.meta.url),
      'utf8',
    ),
  ),
);

function specialist(agent: string, manifestVersion: string) {
  return { agent, manifestVersion };
}

type Pin = ReturnType<typeof specialist>;

function approvedWorkflow(version: number, alpha: Pin, beta: Pin) {
  const nodes = example.nodes.map((node): WorkflowNode => {
    if (node.id !== 'alpha' && node.id !== 'beta') return node;
    const pin = node.id === 'alpha' ? alpha : beta;
    return {
      ...node,
      type: 'specialist_agent',
      config: { ...pin, timeoutMs: 30_000, maxCostMicrousd: 1_000 },
    };
  });
  const documentBytes = Buffer.from(JSON.stringify({ ...example, version, nodes }));
  const contentDigest = createHash('sha256').update(documentBytes).digest('hex');
  const identity = { key: example.key, version, contentDigest };
  const tenant = 'tenant-a';
  return { tenant, approval: { tenant, ...identity }, identity, documentBytes, fixture: 'clean' };
}

const revisions = [
  {
    name: 'original',
    workflow: approvedWorkflow(1, specialist('audit', '1.0.0'), specialist('testing', '3.0.0')),
    required: specialist('audit', '1.0.0'),
    conflicting: specialist('audit', '2.0.0'),
  },
  {
    name: 'updated',
    workflow: approvedWorkflow(2, specialist('audit', '2.0.0'), specialist('testing', '3.0.0')),
    required: specialist('audit', '2.0.0'),
    conflicting: specialist('audit', '1.0.0'),
  },
];
const mixed = approvedWorkflow(3, specialist('audit', '1.0.0'), specialist('audit', '2.0.0'));
const testing = specialist('testing', '3.0.0');
const trace = ['start', 'fork', 'alpha', 'beta', 'join', 'finish'];
const cuts = [
  { after: 'alpha', remaining: ['beta', 'join', 'finish'] },
  { after: 'beta alone', remaining: ['alpha', 'join', 'finish'] },
  { after: 'both specialists', remaining: ['join', 'finish'] },
  { after: 'finish', remaining: [] },
];
const success = (nodeId: string) => ({ nodeId, status: 'succeeded' });
const makeHandler = () => vi.fn(async (_node: WorkflowNode) => 'succeeded' as const);

type Workflow = ReturnType<typeof approvedWorkflow>;

// Capture without requirements so only the resume call decides which specialists are mandatory.
async function capture(workflow: Workflow, remaining: string[]) {
  const handler = makeHandler();
  const full = await runCustomWorkflowSmoke({ ...workflow, handler });
  expect(handler.mock.calls.map(([node]) => node.id)).toEqual(trace);
  expect(full.outcome).toBe('succeeded');
  expect(full.ledger).toEqual({ ...workflow.identity, records: trace.map(success) });

  // Either sibling can finish first. Keep the actual records, including their original statuses.
  const records = full.ledger.records.filter(({ nodeId }) => !remaining.includes(nodeId));
  return { ...full.ledger, records };
}

async function expectRejected(
  workflow: Workflow,
  ledger: WorkflowCompletionLedger,
  requiredSpecialists: Pin[],
  message: string,
) {
  const snapshot = structuredClone(ledger);
  const handler = makeHandler();
  await expect(
    runCustomWorkflowSmoke({ ...workflow, ledger, requiredSpecialists, handler }),
  ).rejects.toThrow(message);
  expect(handler).not.toHaveBeenCalled();
  expect(ledger).toStrictEqual(snapshot);
}

async function expectResumed(
  workflow: Workflow & { requiredSpecialists?: Pin[] },
  ledger: WorkflowCompletionLedger,
  remaining: string[],
) {
  const snapshot = structuredClone(ledger);
  const handler = makeHandler();
  const result = await runCustomWorkflowSmoke({ ...workflow, ledger, handler });

  expect(handler.mock.calls.map(([node]) => node.id)).toEqual(remaining);
  expect(result.outcome).toBe('succeeded');
  expect(result.replay).toEqual({
    completed: [...trace].sort(),
    ready: [],
    waiting: [],
    prevented: [],
  });
  expect(result.ledger).toEqual({
    ...snapshot,
    records: [...snapshot.records, ...remaining.map(success)],
  });
  expect(ledger).toStrictEqual(snapshot);
}

describe.each(revisions)('$name custom workflow', ({ workflow, required, conflicting }) => {
  it.each(cuts)(
    'runs only outstanding nodes after $after with matching pins',
    async ({ remaining }) => {
      const ledger = await capture(workflow, remaining);
      await expectResumed(
        { ...workflow, requiredSpecialists: [testing, required] },
        ledger,
        remaining,
      );
    },
  );

  it.each(cuts)('rejects changed or duplicate requirements after $after', async ({ remaining }) => {
    const ledger = await capture(workflow, remaining);
    await expectRejected(
      workflow,
      ledger,
      [testing, required, specialist('supply', '1.0.0')],
      'Required specialist pin is missing or conflicting: supply',
    );
    await expectRejected(
      workflow,
      ledger,
      [testing, conflicting],
      'Required specialist pin is missing or conflicting: audit',
    );
    await expectRejected(
      workflow,
      ledger,
      [required, specialist('testing', '3.0.1')],
      'Required specialist pin is missing or conflicting: testing',
    );
    await expectRejected(
      workflow,
      ledger,
      [testing, required, { ...required }],
      'Invalid required specialist set',
    );
    await expectRejected(
      workflow,
      ledger,
      [testing, required, conflicting],
      'Invalid required specialist set',
    );
  });
});

describe('one agent with mixed manifest versions on parallel branches', () => {
  it.each(cuts)('rejects either branch version after $after', async ({ remaining }) => {
    const ledger = await capture(mixed, remaining);
    await expectResumed(mixed, ledger, remaining);
    for (const version of ['1.0.0', '2.0.0']) {
      await expectRejected(
        mixed,
        ledger,
        [specialist('audit', version)],
        'Required specialist pin is missing or conflicting: audit',
      );
    }
  });
});
