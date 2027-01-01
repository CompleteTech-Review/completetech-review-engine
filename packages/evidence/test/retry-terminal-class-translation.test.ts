import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareRetryTerminalClassTranslation as compare } from '../src/retry-terminal-class-translation.js';

const src = (path: string, line: number) => ({ repository: 'repo', revision: 'r1', path, line });
const origin = src('src/origin.ts', 1);
const edge = src('src/map.ts', 2);
const end = src('src/classify.ts', 3);
const c = (
  layer: string,
  error: string,
  kind: 'retryable' | 'terminal' | 'unknown',
  source = end,
) => ({ operation: 'op', layer, error, kind, source });
const m = (
  fromLayer: string,
  fromError: string,
  toLayer: string,
  toError: string,
  source = edge,
) => ({ operation: 'op', fromLayer, fromError, toLayer, toError, source });
const revision = (
  middle: string,
  final: string,
  kind: 'retryable' | 'terminal',
  from = 'Cause',
  mappingSource = edge,
) => ({
  mappings: [
    m('service', from, 'adapter', middle, mappingSource),
    m('adapter', middle, 'client', final, mappingSource),
  ],
  classifications: [
    c('service', from, 'terminal', origin),
    c('adapter', middle, 'retryable'),
    c('client', final, kind),
  ],
});
const input = (
  before = revision('Wrapped', 'Remote', 'terminal'),
  after = revision('Wrapped', 'Remote', 'retryable'),
) => ({
  operation: 'op',
  boundaries: ['service', 'adapter', 'client'],
  before,
  after,
});

describe('retry terminal class translation comparison', () => {
  it('reports terminal to retryable with first changed hop and ordered sources', () => {
    expect(compare(input()).diagnostics[0]).toMatchObject({
      code: 'terminal-to-retryable',
      origin: { layer: 'service', error: 'Cause' },
      firstChangedBoundary: {
        fromLayer: 'adapter',
        fromError: 'Wrapped',
        toLayer: 'client',
        toError: 'Remote',
      },
      beforeDecision: 'terminal',
      afterDecision: 'retryable',
      sources: [origin, edge, edge, end, edge, edge, end],
      evidenceLevel: 'static_tool',
    });
  });
  it('keeps converging origins distinct', () => {
    const before = revision('Wrapped', 'Remote', 'terminal');
    const after = {
      ...revision('Wrapped', 'Remote', 'retryable'),
      mappings: [
        m('service', 'Cause', 'adapter', 'Wrapped'),
        m('adapter', 'Wrapped', 'client', 'Remote'),
      ],
    };
    const second = {
      ...revision('Wrapped', 'Remote', 'terminal', 'Other'),
      mappings: [
        m('service', 'Other', 'adapter', 'Wrapped'),
        m('adapter', 'Wrapped', 'client', 'Remote'),
      ],
    };
    const changed = {
      ...second,
      classifications: second.classifications.map((x) =>
        x.layer === 'client' ? { ...x, kind: 'retryable' as const } : x,
      ),
    };
    expect(
      compare({
        ...input(before, after),
        before: {
          ...before,
          mappings: [...before.mappings, ...second.mappings],
          classifications: [...before.classifications, ...second.classifications],
        },
        after: {
          ...after,
          mappings: [...after.mappings, ...changed.mappings],
          classifications: [...after.classifications, ...changed.classifications],
        },
      }).diagnostics,
    ).toHaveLength(2);
  });
  it('detects a changed intermediate code even when the final decision stays retryable', () => {
    const result = compare(
      input(
        revision('OldWrapped', 'Remote', 'retryable'),
        revision('NewWrapped', 'Remote', 'retryable'),
      ),
    );
    expect(result.diagnostics[0]).toMatchObject({
      code: 'translation-changed',
      beforeDecision: 'retryable',
      afterDecision: 'retryable',
      firstChangedBoundary: { fromLayer: 'service', fromError: 'Cause' },
    });
  });
  it('reports reverse changes', () =>
    expect(
      compare(
        input(
          revision('Wrapped', 'Remote', 'retryable'),
          revision('Wrapped', 'Remote', 'terminal'),
        ),
      ).diagnostics[0]?.code,
    ).toBe('retryable-to-terminal'));
  it('marks missing and conflicting mappings or classifications incomplete', () => {
    const base = input();
    expect(
      compare({ ...base, after: { ...base.after, mappings: base.after.mappings.slice(1) } })
        .diagnostics[0]?.code,
    ).toBe('incomplete');
    expect(
      compare({
        ...base,
        after: { ...base.after, mappings: [...base.after.mappings, base.after.mappings[0]!] },
      }).diagnostics[0]?.code,
    ).toBe('incomplete');
    expect(
      compare({
        ...base,
        after: {
          ...base.after,
          classifications: [...base.after.classifications, c('client', 'Remote', 'terminal')],
        },
      }).diagnostics[0]?.code,
    ).toBe('incomplete');
  });
  it('requires every hop and bounds normalized input', () => {
    const base = input();
    expect(() => compare({ ...base, boundaries: Array(1002).fill('x') })).toThrow(
      'invalid normalized input',
    );
    expect(
      compare({
        ...base,
        after: {
          ...base.after,
          mappings: base.after.mappings.map((x) => {
            if (x.fromLayer !== 'adapter') return x;
            const { source: _source, ...withoutSource } = x;
            return withoutSource;
          }),
        },
      }).diagnostics[0]?.code,
    ).toBe('incomplete');
  });
});

describe('retry terminal class translation labeled fixture', () => {
  it('replays independent clean and defect labels and scores exact witnesses', () => {
    const corpus = JSON.parse(
      readFileSync(
        new URL(
          '../../../fixtures/evaluation/retry-terminal-class-translation-v1/corpus.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      version: number;
      cases: {
        id: string;
        label: 'clean' | 'defect';
        input: Parameters<typeof compare>[0];
        expected: unknown[];
      }[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((x) => x.id).sort()).toEqual([
      'clean-stable-terminal',
      'translation-makes-terminal-retryable',
    ]);
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const example of corpus.cases) {
      const observed = compare(example.input).diagnostics.map(
        ({ code, origin, sources, evidenceLevel }) => ({ code, origin, sources, evidenceLevel }),
      );
      const expected = example.expected;
      const key = (x: unknown) => JSON.stringify(x);
      const remaining = [...expected];
      for (const item of observed) {
        const index = remaining.findIndex((want) => key(want) === key(item));
        if (index >= 0) {
          tp++;
          remaining.splice(index, 1);
        } else fp++;
      }
      fn += remaining.length;
    }
    expect({ tp, fp, fn, precision: tp / (tp + fp), recall: tp / (tp + fn) }).toEqual({
      tp: 1,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
    });
  });
});
