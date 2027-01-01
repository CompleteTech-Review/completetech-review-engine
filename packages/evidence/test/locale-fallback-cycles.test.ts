import { describe, expect, it } from 'vitest';
import { analyzeLocaleFallbackCycles } from '../src/locale-fallback-cycles.js';

const config = (locale: string, destinations?: string[] | 'unknown' | 'terminal') => ({
  locale,
  location: { file: `i18n/${locale}.ts`, line: 3, column: 7 },
  ...(destinations === undefined
    ? {}
    : {
        outgoing:
          destinations === 'unknown' || destinations === 'terminal'
            ? { status: destinations as 'unknown' | 'terminal' }
            : { status: 'complete' as const, destinations },
      }),
});

describe('i18next locale fallback cycles', () => {
  it('reports direct self references and a deterministic three locale witness', () => {
    const result = analyzeLocaleFallbackCycles({
      configurations: [
        config('fr', ['fr']),
        config('de', ['en']),
        config('en', ['es']),
        config('es', ['de']),
      ],
      requestedLocales: ['fr', 'de'],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.cycles).toEqual([
      {
        locales: ['de', 'en', 'es'],
        witness: ['de', 'en', 'es', 'de'],
        locations: [config('de').location, config('en').location, config('es').location],
        requestedLocales: ['de'],
      },
      {
        locales: ['fr'],
        witness: ['fr', 'fr'],
        locations: [config('fr').location],
        requestedLocales: ['fr'],
      },
    ]);
  });

  it('finds only reachable cyclic components and includes every requested locale entering one', () => {
    const input = {
      configurations: [
        config('start-a', ['join']),
        config('start-b', ['join']),
        config('join', ['loop-a']),
        config('loop-a', ['loop-b']),
        config('loop-b', ['loop-a']),
        config('unreachable-a', ['unreachable-b']),
        config('unreachable-b', ['unreachable-a']),
        config('leaf', 'terminal'),
      ],
      requestedLocales: ['start-b', 'start-a', 'start-a', 'leaf'],
    };
    expect(analyzeLocaleFallbackCycles(input).cycles).toEqual([
      {
        locales: ['loop-a', 'loop-b'],
        witness: ['loop-a', 'loop-b', 'loop-a'],
        locations: [config('loop-a').location, config('loop-b').location],
        requestedLocales: ['start-a', 'start-b'],
      },
    ]);
  });

  it('handles converging acyclic paths without reporting a cycle', () => {
    const result = analyzeLocaleFallbackCycles({
      configurations: [
        config('first', ['shared']),
        config('second', ['shared']),
        config('shared', ['terminal']),
        config('terminal', 'terminal'),
      ],
      requestedLocales: ['first', 'second'],
    });
    expect(result.cycles).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes explicit terminal configuration from absent and unknown configuration', () => {
    const result = analyzeLocaleFallbackCycles({
      configurations: [
        config('terminal', 'terminal'),
        config('unknown', 'unknown'),
        config('missing'),
      ],
      requestedLocales: ['terminal', 'unknown', 'missing'],
    });
    expect(result.cycles).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-fallback-configuration',
        locale: 'missing',
        location: config('missing').location,
      },
      {
        code: 'unknown-fallback-configuration',
        locale: 'unknown',
        location: config('unknown').location,
      },
    ]);
  });

  it('reports missing destinations at their declaring configuration location and deduplicates edges', () => {
    const result = analyzeLocaleFallbackCycles({
      configurations: [config('fr', ['absent', 'absent']), config('en', ['fr'])],
      requestedLocales: ['en'],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-fallback-destination',
        locale: 'fr',
        destination: 'absent',
        location: config('fr').location,
      },
    ]);
  });

  it('is stable when configuration order and duplicate requested locales change', () => {
    const configurations = [config('a', ['b']), config('b', ['c']), config('c', ['a'])];
    const result = analyzeLocaleFallbackCycles({ configurations, requestedLocales: ['a', 'b'] });
    expect(
      analyzeLocaleFallbackCycles({
        configurations: [...configurations].reverse(),
        requestedLocales: ['b', 'a', 'a'],
      }),
    ).toEqual(result);
  });

  it('rejects duplicate configuration records, sparse arrays and unbounded input', () => {
    expect(() =>
      analyzeLocaleFallbackCycles({
        configurations: [config('a'), config('a')],
        requestedLocales: [],
      }),
    ).toThrow('duplicate locale');
    expect(() =>
      analyzeLocaleFallbackCycles({ configurations: new Array(1), requestedLocales: [] }),
    ).toThrow('invalid input');
    expect(() =>
      analyzeLocaleFallbackCycles({
        configurations: [config('a'.repeat(129))],
        requestedLocales: [],
      }),
    ).toThrow('invalid input');
  });
});
