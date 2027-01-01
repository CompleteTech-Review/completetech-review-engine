import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  validateMarkdownCrossDocumentFragmentMoves,
  type MarkdownMoveResult,
} from '../src/markdown-cross-document-fragment-moves.js';

type Diagnostic = MarkdownMoveResult['diagnostics'][number];
type Label = {
  occurrenceId: string;
  kind: 'stale-link' | 'correct-replacement' | 'unresolved-suggestion';
  diagnostic: Diagnostic | null;
};
type Case = {
  id: string;
  prId: string;
  baseVersion: string;
  headVersion: string;
  input: Parameters<typeof validateMarkdownCrossDocumentFragmentMoves>[0];
  labels: Label[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/section-relocation-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'split-and-slug-change',
  'old-renderer-inventory-missing',
  'current-renderer-inventory-missing',
  'section-identity-not-carried-forward',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  expect(new Set(corpus.cases.map(({ prId }) => prId)).size).toBe(corpus.cases.length);
  return corpus;
}

function expectedDiagnostics(item: Case): Diagnostic[] {
  return item.labels.flatMap(({ diagnostic }) => (diagnostic === null ? [] : [diagnostic]));
}

function evaluate(item: Case): Diagnostic[] {
  return [...validateMarkdownCrossDocumentFragmentMoves(item.input).diagnostics];
}

describe('section relocation corpus v1', () => {
  it('replays versioned synthetic PR labels with exact attribution and disposition', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let staleLinks = 0;
    let correctReplacements = 0;
    let unresolvedSuggestions = 0;

    for (const item of corpus.cases) {
      const links = new Map(item.input.links.map((link) => [link.occurrenceId, link]));
      expect(item.labels.map(({ occurrenceId }) => occurrenceId).sort()).toEqual(
        [...links.keys()].sort(),
      );
      for (const label of item.labels) {
        if (label.kind === 'correct-replacement') {
          correctReplacements++;
          expect(
            label.diagnostic,
            `${item.prId}/${label.occurrenceId}: replacement label`,
          ).toBeNull();
        } else if (label.kind === 'stale-link') {
          staleLinks++;
          expect(label.diagnostic?.status).toBe('suggested');
        } else {
          unresolvedSuggestions++;
          expect(label.diagnostic?.status).toBe('unresolved');
        }
      }
      const measured = score(evaluate(item), expectedDiagnostics(item));
      expect(measured, `${item.prId}: exact diagnostic labels`).toEqual({
        truePositives: expectedDiagnostics(item).length,
        extras: 0,
        misses: 0,
      });
      truePositives += measured.truePositives;
      extras += measured.extras;
      misses += measured.misses;
    }

    const precisionDenominator = truePositives + extras;
    const recallDenominator = truePositives + misses;
    expect({ staleLinks, correctReplacements, unresolvedSuggestions }).toEqual({
      staleLinks: 2,
      correctReplacements: 2,
      unresolvedSuggestions: 3,
    });
    expect({ truePositives, extras, misses, precisionDenominator, recallDenominator }).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precisionDenominator: 5,
      recallDenominator: 5,
    });
    expect(truePositives / precisionDenominator).toBe(1);
    expect(truePositives / recallDenominator).toBe(1);
  });

  it('gives no credit when a correct diagnostic is attributed to a different PR', () => {
    const [source, destination] = loadCorpus().cases.slice(1, 3);
    expect(source).toBeDefined();
    expect(destination).toBeDefined();
    const sourceActual = evaluate(source!);
    const destinationActual = evaluate(destination!);
    const moved = sourceActual[0];
    expect(moved).toBeDefined();
    const sourceScore = score(sourceActual.slice(1), expectedDiagnostics(source!));
    const destinationScore = score(
      [...destinationActual, moved!],
      expectedDiagnostics(destination!),
    );
    expect(sourceScore).toEqual({ truePositives: 0, extras: 0, misses: 1 });
    expect(destinationScore).toEqual({ truePositives: 1, extras: 1, misses: 0 });
    expect(sourceScore.truePositives + destinationScore.truePositives).toBe(1);
  });
});
