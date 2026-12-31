import { describe, expect, it } from 'vitest';
import { checkBrowserOperationAlternatives } from '../src/browser-operation-alternatives.js';

const source = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'head',
  path,
  line,
});
const alpha = { browser: 'alpha', version: '1' };
const beta = { browser: 'beta', version: '2' };
const usage = (feature: string, line = 1) => ({ feature, source: source('src/ui.ts', line) });
const entry = (
  feature: string,
  target: typeof alpha,
  support: 'supported' | 'unsupported' | 'partial' | 'unknown',
) => ({ feature, ...target, support });
const run = (input: unknown) => checkBrowserOperationAlternatives(input as never);

describe('browser operation alternatives', () => {
  it('allows different browsers to satisfy an operation through different paths', () => {
    const result = run({
      operations: [
        {
          id: 'save',
          alternatives: [
            { id: 'native', requirements: [usage('api.native')] },
            { id: 'polyfill', requirements: [usage('api.polyfill')] },
          ],
        },
      ],
      targets: [alpha, beta],
      table: {
        revision: 'table-3',
        entries: [
          entry('api.native', alpha, 'supported'),
          entry('api.polyfill', alpha, 'unsupported'),
          entry('api.native', beta, 'unsupported'),
          entry('api.polyfill', beta, 'supported'),
        ],
      },
    });
    expect(result.operations[0]?.targets.map((target) => target.status)).toEqual([
      'supported',
      'supported',
    ]);
    expect(result.operations[0]?.targets.map((target) => target.supportedAlternatives)).toEqual([
      ['native'],
      ['polyfill'],
    ]);
    expect(result.provenance.tableRevision).toBe('table-3');
  });

  it('requires one whole path to work and retains evidence for ruled out paths', () => {
    const result = run({
      operations: [
        {
          id: 'render',
          alternatives: [
            { id: 'split-a', requirements: [usage('a'), usage('b')] },
            { id: 'split-b', requirements: [usage('c'), usage('d')] },
          ],
        },
      ],
      targets: [alpha],
      table: {
        revision: 'table-4',
        entries: [
          entry('a', alpha, 'supported'),
          entry('b', alpha, 'unsupported'),
          entry('c', alpha, 'unsupported'),
          entry('d', alpha, 'supported'),
        ],
      },
    });
    const target = result.operations[0]?.targets[0];
    expect(target?.status).toBe('incompatible');
    expect(target?.blockedAlternatives).toMatchObject([
      { id: 'split-a', blockingPrerequisites: [{ feature: 'b', tableRevision: 'table-4' }] },
      { id: 'split-b', blockingPrerequisites: [{ feature: 'c', tableRevision: 'table-4' }] },
    ]);
  });

  it('keeps partial support, missing rows, and mixed unknown outcomes unresolved', () => {
    const result = run({
      operations: [
        {
          id: 'op',
          alternatives: [
            { id: 'partial', requirements: [usage('maybe')] },
            { id: 'missing', requirements: [usage('absent')] },
            { id: 'ruled-out', requirements: [usage('no')] },
          ],
        },
      ],
      targets: [alpha],
      table: {
        revision: 'table-5',
        entries: [entry('maybe', alpha, 'partial'), entry('no', alpha, 'unsupported')],
      },
    });
    const target = result.operations[0]?.targets[0];
    expect(target?.status).toBe('unknown');
    expect(target?.unresolvedAlternatives.map((path) => path.id)).toEqual(['partial', 'missing']);
    expect(target?.unresolvedAlternatives[0]?.blockingPrerequisites[0]).toMatchObject({
      status: 'partial',
      tableRevision: 'table-5',
    });
    expect(target?.unresolvedAlternatives[1]?.blockingPrerequisites[0]).toMatchObject({
      reason: 'missing-entry',
      tableRevision: 'table-5',
    });
  });

  it('keeps operations unknown when no path can be evaluated and rejects duplicate path identities', () => {
    const result = run({
      operations: [{ id: 'op', alternatives: [{ id: 'one', requirements: [usage('x')] }] }],
      targets: [alpha],
    });
    expect(result.operations[0]?.targets[0]?.status).toBe('unknown');
    expect(() =>
      run({
        operations: [
          {
            id: 'op',
            alternatives: [
              { id: 'same', requirements: [usage('x')] },
              { id: 'same', requirements: [usage('y')] },
            ],
          },
        ],
        targets: [alpha],
      }),
    ).toThrow('invalid normalized input');
  });
});
