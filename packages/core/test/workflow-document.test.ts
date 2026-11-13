import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  WORKFLOW_NODE_TYPES,
  WorkflowDocumentJsonSchema,
  WorkflowDocumentSchema,
  WorkflowDocumentShapeSchema,
  type WorkflowDocument,
} from '../src/workflow-document.js';

const fixture = () =>
  JSON.parse(
    readFileSync(
      new URL('../../../docs/examples/workflow-document-v1.json', import.meta.url),
      'utf8',
    ),
  ) as WorkflowDocument;

describe('replacement workflow document contract v1', () => {
  it('publishes an example exercising every persisted node type', () => {
    const document = fixture();
    expect(WorkflowDocumentSchema.parse(document)).toEqual(document);
    expect(new Set(document.nodes.map((node) => node.type))).toEqual(new Set(WORKFLOW_NODE_TYPES));
    const migration = readFileSync(
      new URL('../../db/migrations/0018_workflow_schema.sql', import.meta.url),
      'utf8',
    );
    const persistedTypes = migration
      .match(/node_type IN \(([\s\S]*?)\)/)?.[1]
      ?.match(/'[a-z_]+'/g)
      ?.map((type) => type.slice(1, -1));
    expect(persistedTypes).toEqual(WORKFLOW_NODE_TYPES);
  });

  it('publishes the exact generated structural JSON Schema', () => {
    const published = JSON.parse(
      readFileSync(
        new URL('../../../docs/schemas/workflow-document-v1.schema.json', import.meta.url),
        'utf8',
      ),
    ) as unknown;
    expect(published).toEqual(WorkflowDocumentJsonSchema);
  });

  it('accepts node order independently of graph order', () => {
    const document = fixture();
    document.nodes.reverse();
    expect(WorkflowDocumentSchema.safeParse(document).success).toBe(true);
  });

  it('accepts the largest version supported by the workflow storage contract', () => {
    const document = fixture();
    document.version = 2_147_483_647;
    expect(WorkflowDocumentSchema.safeParse(document).success).toBe(true);
  });

  it.each([
    ['unknown root field', (d: WorkflowDocument) => Object.assign(d, { secret: 'unwanted' })],
    ['unsupported schema version', (d: WorkflowDocument) => Object.assign(d, { schemaVersion: 2 })],
    [
      'unknown node field',
      (d: WorkflowDocument) => Object.assign(d.nodes[0]!, { tenant: 'other' }),
    ],
    ['unknown node type', (d: WorkflowDocument) => Object.assign(d.nodes[0]!, { type: 'shell' })],
    [
      'unknown config field',
      (d: WorkflowDocument) => Object.assign(d.nodes[0]!.config, { command: 'sh' }),
    ],
    [
      'duplicate id',
      (d: WorkflowDocument) => {
        d.nodes[1]!.id = d.nodes[0]!.id;
      },
    ],
    [
      'duplicate dependency',
      (d: WorkflowDocument) => {
        d.nodes[1]!.dependsOn.push('start');
      },
    ],
    [
      'unknown dependency',
      (d: WorkflowDocument) => {
        d.nodes[1]!.dependsOn = ['missing'];
      },
    ],
    [
      'self dependency',
      (d: WorkflowDocument) => {
        d.nodes[1]!.dependsOn = ['route'];
      },
    ],
    [
      'cycle',
      (d: WorkflowDocument) => {
        d.nodes[1]!.dependsOn = ['cap'];
      },
    ],
    [
      'extra root',
      (d: WorkflowDocument) => {
        d.nodes[1]!.dependsOn = [];
      },
    ],
    [
      'missing finish',
      (d: WorkflowDocument) => {
        d.nodes.pop();
      },
    ],
    [
      'missing trigger',
      (d: WorkflowDocument) => {
        d.nodes.shift();
      },
    ],
    [
      'disconnected finish',
      (d: WorkflowDocument) => {
        d.nodes.at(-1)!.dependsOn = ['start'];
      },
    ],
    [
      'unbounded execution',
      (d: WorkflowDocument) => {
        Object.assign(d.nodes[3]!.config, { timeoutMs: 3_600_001 });
      },
    ],
    [
      'no execution budget',
      (d: WorkflowDocument) => {
        Object.assign(d.nodes[3]!.config, { maxCostMicrousd: 0 });
      },
    ],
    [
      'too much concurrency',
      (d: WorkflowDocument) => {
        Object.assign(d.nodes[5]!.config, { maxConcurrency: 33 });
      },
    ],
    [
      'unbounded reruns',
      (d: WorkflowDocument) => {
        Object.assign(d.nodes[12]!.config, { maxIterations: 4 });
      },
    ],
    [
      'fractional version',
      (d: WorkflowDocument) => {
        d.version = 1.5;
      },
    ],
    [
      'version outside the storage integer range',
      (d: WorkflowDocument) => {
        d.version = 2_147_483_648;
      },
    ],
    [
      'consensus with one input',
      (d: WorkflowDocument) => {
        d.nodes[10]!.dependsOn = ['model-b'];
      },
    ],
    [
      'continued model changes',
      (d: WorkflowDocument) => {
        Object.assign(d.nodes[8]!.config, { model: 'other' });
      },
    ],
    [
      'continued context has no model predecessor',
      (d: WorkflowDocument) => {
        d.nodes[8]!.dependsOn = ['security'];
      },
    ],
    [
      'continued context has ambiguous inputs',
      (d: WorkflowDocument) => {
        d.nodes[8]!.dependsOn.push('correctness');
      },
    ],
    [
      'too many nodes',
      (d: WorkflowDocument) => {
        while (d.nodes.length < 129) d.nodes.push(d.nodes[0]!);
      },
    ],
  ])('rejects %s', (_name, mutate) => {
    const document = fixture();
    mutate(document);
    expect(WorkflowDocumentSchema.safeParse(document).success).toBe(false);
  });

  it('does not confuse structural validation with graph validation', () => {
    const document = fixture();
    document.nodes[1]!.dependsOn = ['missing'];
    expect(WorkflowDocumentShapeSchema.safeParse(document).success).toBe(true);
    expect(WorkflowDocumentSchema.safeParse(document).success).toBe(false);
  });
});
