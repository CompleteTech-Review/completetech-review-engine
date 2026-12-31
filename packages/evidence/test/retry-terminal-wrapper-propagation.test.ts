import { describe, expect, it } from 'vitest';
import { analyzeRetryTerminalWrapperPropagation as analyze } from '../src/retry-terminal-wrapper-propagation.js';

const src = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'abc123',
  path,
  line,
});
const inner = src('src/inner.ts', 10);
const wrap = src('src/wrapper.ts', 20);
const outer = src('src/outer.ts', 30);
const policy = (layer: string, id: string, retryOn: string[], source = outer) => ({
  operation: 'op',
  layer,
  id,
  retryOn,
  source,
});
const classify = (
  layer: string,
  error: string,
  kind: 'retryable' | 'terminal' | 'unknown',
  source = inner,
) => ({ operation: 'op', layer, error, kind, source });
const map = (
  fromLayer: string,
  fromError: string,
  toLayer: string,
  toError: string,
  source = wrap,
  unconditional = true,
) => ({ operation: 'op', fromLayer, fromError, toLayer, toError, source, unconditional });
const basic = () => ({
  policies: [policy('outer', 'outer-policy', ['OuterError'])],
  classifications: [
    classify('inner', 'CauseError', 'terminal', inner),
    classify('outer', 'OuterError', 'retryable', outer),
  ],
  translations: [map('inner', 'CauseError', 'outer', 'OuterError')],
});

describe('retry terminal wrapper propagation', () => {
  it('reports a terminal cause retried by an outer policy with an ordered witness', () => {
    const result = analyze(basic());
    expect(result.diagnostics).toMatchObject([
      {
        code: 'terminal-retried-after-wrapping',
        operation: 'op',
        errorChain: ['CauseError', 'OuterError'],
        policyIds: ['outer-policy'],
        sources: [inner, wrap, outer, outer],
      },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('follows longer explicit translation chains', () => {
    const input = basic();
    const result = analyze({
      ...input,
      policies: [policy('outer', 'p3', ['FinalError'])],
      classifications: [
        ...input.classifications,
        classify('middle', 'MiddleError', 'retryable', wrap),
        classify('outer', 'FinalError', 'retryable', outer),
      ],
      translations: [
        map('inner', 'CauseError', 'middle', 'MiddleError', wrap),
        map('middle', 'MiddleError', 'outer', 'FinalError', outer),
      ],
    });
    expect(result.diagnostics[0]).toMatchObject({
      code: 'terminal-retried-after-wrapping',
      errorChain: ['CauseError', 'MiddleError', 'FinalError'],
      policyIds: ['p3'],
    });
  });

  it('honors a terminal classification at the outer layer', () => {
    const input = basic();
    const result = analyze({
      ...input,
      classifications: [
        classify('inner', 'CauseError', 'terminal', inner),
        classify('outer', 'OuterError', 'terminal', outer),
      ],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps converging causes separate when their classifications differ', () => {
    const result = analyze({
      policies: [policy('outer', 'p', ['Shared'])],
      classifications: [
        classify('first', 'TerminalCause', 'terminal', inner),
        classify('second', 'RetryCause', 'retryable', wrap),
        classify('outer', 'Shared', 'retryable', outer),
      ],
      translations: [
        map('first', 'TerminalCause', 'outer', 'Shared', wrap),
        map('second', 'RetryCause', 'outer', 'Shared', outer),
      ],
    });
    expect(result.diagnostics.map((d) => d.errorChain)).toEqual([['TerminalCause', 'Shared']]);
  });

  it('does not join an unrelated operation that shares the error name', () => {
    const input = basic();
    const result = analyze({
      ...input,
      policies: [{ ...policy('outer', 'other-policy', ['OuterError']), operation: 'other-op' }],
      classifications: [
        ...input.classifications,
        { ...classify('inner', 'CauseError', 'terminal', inner), operation: 'other-op' },
      ],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('marks unresolved conditional mappings incomplete', () => {
    const input = basic();
    const result = analyze({
      ...input,
      translations: [map('inner', 'CauseError', 'outer', 'OuterError', wrap, false)],
    });
    expect(result.diagnostics[0]).toMatchObject({
      code: 'incomplete',
      errorChain: ['CauseError', 'OuterError'],
    });
  });

  it('detects cycles without looping', () => {
    const result = analyze({
      policies: [],
      classifications: [
        classify('a', 'AError', 'terminal', inner),
        classify('b', 'BError', 'retryable', wrap),
      ],
      translations: [
        map('a', 'AError', 'b', 'BError', wrap),
        map('b', 'BError', 'a', 'AError', outer),
      ],
    });
    expect(result.diagnostics.map((d) => d.code)).toContain('cyclic-mapping');
  });

  it('marks missing cause classifications incomplete and enforces aggregate bounds', () => {
    const input = basic();
    const missing = analyze({
      ...input,
      classifications: input.classifications.filter((c) => c.layer !== 'outer'),
    });
    expect(missing.diagnostics[0]?.code).toBe('incomplete');
    expect(() =>
      analyze({ ...input, translations: Array(1001).fill(input.translations[0]) }),
    ).toThrow('invalid normalized input');
  });
});
