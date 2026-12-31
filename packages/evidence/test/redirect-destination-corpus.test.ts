import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MARKDOWN_REDIRECT_CHAINS_VERSION,
  resolveMarkdownRedirectChains,
  type MarkdownRedirectDiagnosticCode,
} from '../src/markdown-redirect-chains.js';

type ResolverInput = Parameters<typeof resolveMarkdownRedirectChains>[0];

type CaseCategory =
  'scored' | 'conflicting-redirect' | 'missing-anchor-metadata' | 'incomplete-inventory';

type Observation = {
  caseId: string;
  sourcePath: string;
  line: number;
  finalResolution: string;
  code: MarkdownRedirectDiagnosticCode;
};

type CorpusCase = {
  id: string;
  category: CaseCategory;
  description: string;
  input: ResolverInput;
  expected: Observation[];
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/redirect-destination-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

const REQUIRED_CASE_IDS = [
  'reachable-redirect-cycle',
  'dangling-final-route',
  'disappeared-final-fragment',
  'two-sources-one-chain',
  'redirect-fragment-override',
  'corrected-destination',
  'conflicting-redirects',
  'missing-anchor-metadata',
  'incomplete-inventory',
] as const;

function resolveRelativeDestination(
  baseRoute: string,
  destination: string,
): { route: string; fragment: string; hasFragment: boolean } {
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  const path = decodeURIComponent(rawPath);
  const fragment = hash < 0 ? '' : decodeURIComponent(destination.slice(hash + 1));
  const parts = baseRoute.split('/');
  if (path) {
    parts.pop();
    for (const part of path.split('/')) {
      if (part === '..') parts.pop();
      else if (part !== '' && part !== '.') parts.push(part);
    }
  }
  return { route: parts.join('/'), fragment, hasFragment: hash >= 0 };
}

function traceFinalResolution(input: ResolverInput, sourcePath: string, line: number): string {
  const link = input.links.find((item) => item.sourcePath === sourcePath && item.line === line);
  if (!link) throw new Error(`missing source link for ${sourcePath}:${line}`);
  const redirects = new Map<string, string[]>();
  for (const item of input.redirects) {
    const targets = redirects.get(item.from) ?? [];
    targets.push(item.to);
    redirects.set(item.from, targets);
  }
  const initial = resolveRelativeDestination(link.sourceRoute, link.destination);
  let current = initial.route;
  let fragment = initial.fragment;
  const visited = new Set<string>();
  for (let hop = 0; hop <= 16; hop += 1) {
    const candidates = redirects.get(current);
    if (!candidates) break;
    if (candidates.length !== 1 || visited.has(current)) {
      return `route:${current}`;
    }
    visited.add(current);
    const next = resolveRelativeDestination(current, candidates[0]!);
    current = next.route;
    if (next.hasFragment) fragment = next.fragment;
  }
  return fragment ? `route:${current}#${fragment}` : `route:${current}`;
}

function identity(observation: Observation): string {
  return JSON.stringify([
    observation.caseId,
    observation.sourcePath,
    observation.line,
    observation.finalResolution,
    observation.code,
  ]);
}

function scoreOneToOne(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(identity(observation));
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('redirect-destination-corpus-v1');
  expect(corpus.agentId).toBe('docsmith');
  expect(corpus.checkerVersion).toBe(MARKDOWN_REDIRECT_CHAINS_VERSION);
  expect(corpus.scope).toMatch(/no http lookups, builds or external link checks/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    for (const label of entry.expected) expect(label.caseId).toBe(entry.id);
  }
  return corpus;
}

function observe(entry: CorpusCase): Observation[] {
  const result = resolveMarkdownRedirectChains(entry.input);
  expect(result.validatorVersion).toBe(MARKDOWN_REDIRECT_CHAINS_VERSION);
  expect(result.evidenceLevel).toBe('static_tool');
  return result.diagnostics.map((diagnostic) => ({
    caseId: entry.id,
    sourcePath: diagnostic.sourcePath,
    line: diagnostic.line,
    finalResolution: traceFinalResolution(entry.input, diagnostic.sourcePath, diagnostic.line),
    code: diagnostic.code,
  }));
}

describe('DocSmith redirect destination corpus v1', () => {
  it('scores core redirect failure cases one to one with precision and recall of 1', () => {
    const corpus = loadCorpus();
    const scoredCases = corpus.cases.filter((entry) => entry.category === 'scored');
    expect(scoredCases.map((entry) => entry.id).sort()).toEqual(
      [
        'corrected-destination',
        'dangling-final-route',
        'disappeared-final-fragment',
        'reachable-redirect-cycle',
        'redirect-fragment-override',
        'two-sources-one-chain',
      ].sort(),
    );

    const expectedAll: Observation[] = [];
    const actualAll: Observation[] = [];
    for (const entry of scoredCases) {
      const actual = observe(entry);
      expect(scoreOneToOne(entry.expected, actual), `${entry.id}: scored observations`).toEqual({
        truePositives: entry.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: entry.expected.length,
        recallDenominator: entry.expected.length,
        precision: entry.expected.length ? 1 : null,
        recall: entry.expected.length ? 1 : null,
      });
      expectedAll.push(...entry.expected);
      actualAll.push(...actual);
    }

    expect(scoreOneToOne(expectedAll, actualAll)).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 6,
      recallDenominator: 6,
      precision: 1,
      recall: 1,
    });
  });

  it('asserts conflicting redirects, missing anchor metadata and incomplete inventories separately', () => {
    const corpus = loadCorpus();

    const conflictCase = corpus.cases.find((entry) => entry.category === 'conflicting-redirect');
    expect(conflictCase?.id).toBe('conflicting-redirects');
    const conflictActual = observe(conflictCase!);
    expect(scoreOneToOne(conflictCase!.expected, conflictActual)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
    expect(conflictActual.map((item) => item.code)).toEqual(['conflicting-redirect']);

    const unknownAnchorCase = corpus.cases.find(
      (entry) => entry.category === 'missing-anchor-metadata',
    );
    expect(unknownAnchorCase?.id).toBe('missing-anchor-metadata');
    const unknownAnchorActual = observe(unknownAnchorCase!);
    expect(scoreOneToOne(unknownAnchorCase!.expected, unknownAnchorActual)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
    expect(unknownAnchorActual.map((item) => item.code)).toEqual(['unknown-anchors']);

    const incompleteCase = corpus.cases.find((entry) => entry.category === 'incomplete-inventory');
    expect(incompleteCase?.id).toBe('incomplete-inventory');
    const incompleteActual = observe(incompleteCase!);
    expect(scoreOneToOne(incompleteCase!.expected, incompleteActual)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 1,
      recall: 1,
    });
    expect(incompleteActual.map((item) => item.code)).toEqual(['unresolved-inventory']);
  });

  it('reports one miss and one extra when an independent label changes', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'dangling-final-route');
    expect(entry).toBeDefined();
    const actual = observe(entry!);
    const changedLabel = entry!.expected.map((item) => ({
      ...item,
      finalResolution: 'route:docs/other-page.md',
    }));
    expect(scoreOneToOne(changedLabel, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });
});
