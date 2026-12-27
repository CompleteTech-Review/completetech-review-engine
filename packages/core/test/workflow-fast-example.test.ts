import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WorkflowDocumentSchema } from '../src/workflow-document.js';

describe('synthetic Fast workflow example', () => {
  it('validates the bounded trigger, routing, single targeted review and finish graph', () => {
    const input: unknown = JSON.parse(
      readFileSync(
        new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url),
        'utf8',
      ),
    );
    const document = WorkflowDocumentSchema.parse(input);
    expect(document.key).toBe('fixture-fast');
    expect(document.version).toBe(1);
    expect(document.nodes).toEqual([
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      {
        id: 'route',
        type: 'routing',
        dependsOn: ['start'],
        config: { preset: 'fixture-fast' },
      },
      {
        id: 'targeted-review',
        type: 'specialist_agent',
        dependsOn: ['route'],
        config: {
          agent: 'fixture-specialist',
          manifestVersion: '1.0.0',
          timeoutMs: 30000,
          maxCostMicrousd: 100000,
        },
      },
      { id: 'finish', type: 'finish', dependsOn: ['targeted-review'], config: {} },
    ]);
  });
});
