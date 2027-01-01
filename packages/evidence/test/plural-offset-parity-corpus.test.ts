import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareIcuPluralOffsets,
  type IcuPluralOffsetParityInput,
} from '../src/icu-plural-offset-parity.js';
import {
  compareIcuExactSelectors,
  type IcuExactSelectorParityInput,
} from '../src/icu-exact-selector-parity.js';

interface Label {
  message: string;
  path: string[];
  argument?: string;
  occurrence: number;
  kind: string;
  selector?: string;
}
interface Case {
  id: string;
  locale: string;
  source: IcuPluralOffsetParityInput['source'];
  target: IcuPluralOffsetParityInput['target'];
  expectedOffset: Label[];
  expectedExact: Label[];
  expectedUnavailable: { message: string; kind: string }[];
}
const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('./fixtures/evaluation/plural-offset-parity-corpus-v1/corpus.json', import.meta.url),
    ),
    'utf8',
  ),
) as { version: number; corpusId: string; cases: Case[] };

function identity(label: Label): string {
  return JSON.stringify([
    label.message,
    label.path,
    label.argument ?? '',
    label.occurrence,
    label.kind,
    label.selector ?? '',
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, falsePositives: actual.length - truePositives, misses: remaining.length };
}

function replay(item: Case) {
  const offset = compareIcuPluralOffsets({
    targetLocale: item.locale,
    source: item.source,
    target: item.target,
    requiredMessageIds: [...new Set([...item.source, ...item.target].map(({ id }) => id))],
    sourceComplete: true,
    targetComplete: true,
  });
  const exact = compareIcuExactSelectors({
    targetLocale: item.locale,
    source: item.source as unknown as IcuExactSelectorParityInput['source'],
    target: item.target as unknown as IcuExactSelectorParityInput['target'],
  });
  const toLabels = (
    diagnostics: readonly {
      messageId: string;
      path?: readonly string[];
      argument?: string;
      code: string;
      selector?: string;
    }[],
  ) => {
    const counts = new Map<string, number>();
    return diagnostics.map((diagnostic) => {
      const path = [...(diagnostic.path ?? [])];
      const base = JSON.stringify([
        diagnostic.messageId,
        path,
        diagnostic.argument ?? '',
        diagnostic.code,
        diagnostic.selector ?? '',
      ]);
      const occurrence = counts.get(base) ?? 0;
      counts.set(base, occurrence + 1);
      return {
        message: diagnostic.messageId,
        path,
        ...(diagnostic.argument ? { argument: diagnostic.argument } : {}),
        occurrence,
        kind: diagnostic.code,
        ...(diagnostic.selector ? { selector: diagnostic.selector } : {}),
      };
    });
  };
  return {
    offset: toLabels(offset.diagnostics),
    exact: toLabels(exact.diagnostics),
  };
}

describe('plural offset and exact selector corpus replay', () => {
  it('matches independently authored labels one to one and separates unavailable evidence', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('plural-offset-parity-corpus-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'offset-changes-exact-coverage-stays-constant',
      'selector-disappears-offset-stays-intact',
      'nested-reused-names-reordered-branches-stay-scoped',
      'explicit-and-implicit-zero-are-clean',
      'unavailable-parser-evidence-is-not-clean',
    ]);
    for (const item of corpus.cases) {
      const observed = replay(item);
      const unavailableOffset = observed.offset.filter(({ kind }) => kind === 'syntax-unavailable');
      const unavailableExact = observed.exact.filter(({ kind }) => kind === 'syntax-unavailable');
      expect(
        score(
          item.expectedOffset,
          observed.offset.filter(({ kind }) => kind !== 'syntax-unavailable'),
        ),
        `${item.id} offset`,
      ).toEqual({
        truePositives: item.expectedOffset.length,
        falsePositives: 0,
        misses: 0,
      });
      expect(
        score(
          item.expectedExact,
          observed.exact.filter(({ kind }) => kind !== 'syntax-unavailable'),
        ),
        `${item.id} exact`,
      ).toEqual({
        truePositives: item.expectedExact.length,
        falsePositives: 0,
        misses: 0,
      });
      if (item.expectedUnavailable.length) {
        expect(
          [...unavailableOffset, ...unavailableExact].map(({ message, kind }) => ({
            message,
            kind,
          })),
        ).toEqual(item.expectedUnavailable);
      } else {
        expect(unavailableOffset.length + unavailableExact.length).toBe(0);
      }
    }
  });

  it('keeps a changed branch from satisfying a label on another branch', () => {
    const item = corpus.cases.find(
      ({ id }) => id === 'nested-reused-names-reordered-branches-stay-scoped',
    )!;
    const observed = replay(item).offset;
    const wrongBranchLabel = item.expectedOffset.map((label) => ({
      ...label,
      path: ['count', '=0', 'count'],
    }));
    expect(score(wrongBranchLabel, observed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
    });
  });
});
