import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareOpenApiServerPathPrefixes } from '../src/openapi-server-path-prefix.js';

type Result = ReturnType<typeof compareOpenApiServerPathPrefixes>;
type Diagnostic = Result['diagnostics'][number];
interface Case {
  id: string;
  head: 'seeded' | 'seeded-corrected' | 'clean' | 'unsupported';
  before: unknown;
  after: unknown;
  expectedStatus: Result['status'];
  expected: Diagnostic[];
}

const fixture = new URL(
  '../../../fixtures/evaluation/server-prefix-coverage-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as { version: number; cases: Case[] };
const exchange = corpus.cases.find(({ id }) => id === 'seeded-method-exchange')!;

function match(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(observation, label));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function score(counts: ReturnType<typeof match>) {
  const { truePositives, extras, misses } = counts;
  return {
    ...counts,
    precision: truePositives + extras ? truePositives / (truePositives + extras) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('APIShield server prefix coverage corpus v1', () => {
  it('keeps the fixed comparisons and their label categories', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, head }) => [id, head]).sort()).toEqual([
      ['clean-additive-override', 'clean'],
      ['clean-equivalent-roots-and-reordering', 'clean'],
      ['corrected-method-exchange', 'seeded-corrected'],
      ['seeded-inherited-root-loss', 'seeded'],
      ['seeded-method-exchange', 'seeded'],
      ['unsupported-relative-server', 'unsupported'],
      ['unsupported-template-suppresses-partial-loss', 'unsupported'],
    ]);
  });

  it('holds the origin and combined prefixes constant across the method exchange', () => {
    type Servers = { servers: { url: string }[] };
    for (const revision of [exchange.before, exchange.after]) {
      const doc = revision as Servers & { paths: { '/orders': { get: unknown; post: Servers } } };
      const orders = doc.paths['/orders'];
      expect(orders.get).toEqual({});
      expect(orders).not.toHaveProperty('servers');
      const urls = [...doc.servers, ...orders.post.servers].map(({ url }) => new URL(url));
      expect(new Set(urls.map(({ origin }) => origin))).toEqual(
        new Set(['https://api.example.com']),
      );
      expect(new Set(urls.map(({ pathname }) => pathname))).toEqual(
        new Set(['/archive', '/read', '/shared', '/write']),
      );
    }
  });

  it('scores exact losses once per case and checks unsupported comparisons separately', () => {
    const total = { truePositives: 0, extras: 0, misses: 0 };
    let inconclusiveCases = 0;
    for (const item of corpus.cases) {
      const result = compareOpenApiServerPathPrefixes(item.before, item.after);
      expect(result.status, item.id).toBe(item.expectedStatus);
      if (item.head === 'unsupported') {
        expect(result.status, item.id).toBe('inconclusive');
        expect(item.expected, item.id).toEqual([{ code: 'inconclusive' }]);
        expect(result.diagnostics, item.id).toStrictEqual(item.expected);
        inconclusiveCases++;
        continue;
      }

      expect(result.status, item.id).toBe('complete');
      if (item.head === 'seeded') {
        expect(item.expected.length, item.id).toBeGreaterThan(0);
        for (const label of item.expected)
          expect(label.code, item.id).toBe('server-path-prefix-lost');
      } else {
        expect(item.expected, item.id).toEqual([]);
      }
      const counts = match(result.diagnostics, item.expected);
      expect(counts, item.id).toEqual({
        truePositives: item.expected.length,
        extras: 0,
        misses: 0,
      });
      total.truePositives += counts.truePositives;
      total.extras += counts.extras;
      total.misses += counts.misses;
    }

    const measured = { ...score(total), inconclusiveCases };
    console.info('APIShield local server prefix scores', measured);
    expect(measured).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      inconclusiveCases: 2,
    });
  });

  it.each(['method', 'lostPrefixes', 'addedPrefixes'] as const)(
    'loses both matches when the exchange labels swap only %s',
    (field) => {
      const { diagnostics } = compareOpenApiServerPathPrefixes(exchange.before, exchange.after);
      const [first, second] = exchange.expected;
      if (first?.code !== 'server-path-prefix-lost' || second?.code !== 'server-path-prefix-lost')
        throw new Error('The exchange requires two labeled losses');
      const scrambled = [
        { ...first, [field]: second[field] },
        { ...second, [field]: first[field] },
      ];
      expect(score(match(diagnostics, scrambled))).toEqual({
        truePositives: 0,
        extras: 2,
        misses: 2,
        precision: 0,
        recall: 0,
      });
    },
  );

  it('cannot reuse a single label for duplicate observations', () => {
    const { diagnostics } = compareOpenApiServerPathPrefixes(exchange.before, exchange.after);
    const first = diagnostics[0]!;
    expect(score(match([first, first], exchange.expected))).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
