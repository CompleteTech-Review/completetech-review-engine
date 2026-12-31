import { describe, expect, it } from 'vitest';
import {
  checkBrowserCompoundFeatureSupport,
  BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
} from '../src/browser-compound-feature-support.js';

const source = { repository: 'repo', revision: 'abc', path: 'src/ui.ts', line: 9 };
const usage = (feature: string, line = source.line) => ({
  feature,
  source: { ...source, line },
});
const targets = [
  { browser: 'alpha', version: '1' },
  { browser: 'beta', version: '2' },
];
const entry = (
  feature: string,
  target: (typeof targets)[number],
  support: 'supported' | 'unsupported' | 'partial' | 'unknown',
  flags?: string[],
) => ({ feature, ...target, support, ...(flags ? { flags } : {}) });
const run = (value: unknown) => checkBrowserCompoundFeatureSupport(value as never);

describe('offline browser compound feature support', () => {
  it('evaluates every prerequisite per exact target without combining disjoint support', () => {
    const result = run({
      operations: [{ id: 'save', requirements: [usage('api.a'), usage('api.b')] }],
      targets,
      table: {
        revision: 'table-7',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'unsupported'),
          entry('api.a', targets[1]!, 'unsupported'),
          entry('api.b', targets[1]!, 'supported'),
        ],
      },
    });
    expect(result.operations[0]!.targets.map((item) => item.status)).toEqual([
      'incompatible',
      'incompatible',
    ]);
    expect(
      result.operations[0]!.targets.map((item) => item.blockingPrerequisites[0]?.feature),
    ).toEqual(['api.b', 'api.a']);
    expect(result.operations[0]!.targets[0]!.blockingPrerequisites[0]).toMatchObject({
      source: { ...source, line: 9 },
      tableRevision: 'table-7',
      reason: 'table-unsupported',
    });
  });

  it('shares requirements across operations and canonicalizes duplicate operations inputs and records', () => {
    const common = usage('api.shared');
    const result = run({
      operations: [
        { id: 'first', requirements: [common, common] },
        { id: 'second', requirements: [common, usage('api.extra')] },
      ],
      targets: [targets[0], targets[0]],
      table: {
        revision: 'table-8',
        entries: [
          entry('api.shared', targets[0]!, 'supported'),
          entry('api.shared', targets[0]!, 'supported'),
          entry('api.extra', targets[0]!, 'supported'),
        ],
      },
    });
    expect(result.operations.map((operation) => operation.targets)).toEqual([
      [{ target: targets[0], status: 'supported', blockingPrerequisites: [] }],
      [{ target: targets[0], status: 'supported', blockingPrerequisites: [] }],
    ]);
  });

  it('keeps missing, unknown, partial and flagged prerequisites unresolved with provenance', () => {
    const result = run({
      operations: [
        {
          id: 'render',
          requirements: [usage('missing'), usage('unknown'), usage('partial'), usage('flagged')],
        },
      ],
      targets: [targets[0]],
      table: {
        revision: 'table-9',
        entries: [
          entry('unknown', targets[0]!, 'unknown'),
          entry('partial', targets[0]!, 'partial'),
          entry('flagged', targets[0]!, 'supported', ['prefix-required']),
        ],
      },
    });
    expect(result.operations[0]!.targets[0]).toMatchObject({
      status: 'unknown',
      blockingPrerequisites: [
        {
          feature: 'missing',
          reason: 'missing-entry',
          status: 'unknown',
          tableRevision: 'table-9',
        },
        {
          feature: 'unknown',
          reason: 'table-unknown',
          status: 'unknown',
          tableRevision: 'table-9',
        },
        {
          feature: 'partial',
          reason: 'table-partial',
          status: 'partial',
          tableRevision: 'table-9',
        },
        {
          feature: 'flagged',
          reason: 'support-flags',
          status: 'partial',
          flags: ['prefix-required'],
          tableRevision: 'table-9',
        },
      ],
    });
  });

  it('reports fully supported combinations and unknown rather than vacuous support', () => {
    const result = run({
      operations: [
        { id: 'ready', requirements: [usage('api.a'), usage('api.b')] },
        { id: 'empty', requirements: [] },
      ],
      targets: [targets[0]],
      table: {
        revision: 'table-10',
        entries: [
          entry('api.a', targets[0]!, 'supported'),
          entry('api.b', targets[0]!, 'supported'),
        ],
      },
    });
    expect(result.operations.map((operation) => operation.targets[0]!.status)).toEqual([
      'supported',
      'unknown',
    ]);
    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
      checkVersion: '1.0.0',
      tableRevision: 'table-10',
      evidenceLevel: 'static_tool',
    });
  });

  it('distinguishes confirmed incompatibility from unresolved data and rejects unsafe bounds', () => {
    const result = run({
      operations: [{ id: 'op', requirements: [usage('no')] }],
      targets: [targets[0]],
      table: { revision: 'table-11', entries: [entry('no', targets[0]!, 'unsupported')] },
    });
    expect(result.operations[0]!.targets[0]).toMatchObject({
      status: 'incompatible',
      blockingPrerequisites: [{ status: 'unsupported', reason: 'table-unsupported' }],
    });
    for (const input of [
      {
        operations: [
          { id: 'duplicate', requirements: [] },
          { id: 'duplicate', requirements: [] },
        ],
        targets,
      },
      {
        operations: [{ id: 'op', requirements: [usage('x')] }],
        targets: Array(1001).fill(targets[0]),
      },
      { operations: [{ id: 'op', requirements: Array(1001).fill(usage('x')) }], targets },
    ])
      expect(() => run(input)).toThrow('invalid normalized input');
  });
});
