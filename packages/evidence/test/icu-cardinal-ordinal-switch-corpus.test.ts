import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareIcuSelectorKindDrift } from '../src/icu-selector-kind-drift.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

type Label = {
  locale: string;
  messageId: string;
  branchPath: string[];
  argument: string;
  sourceKind: 'plural' | 'selectordinal';
  targetKind: 'plural' | 'selectordinal';
};
type Case = {
  id: string;
  category: 'supported' | 'clean' | 'uncertain';
  locale: string;
  messageId: string;
  source: NonNullable<FormatJsMessageObservation['arguments']>;
  target?: NonNullable<FormatJsMessageObservation['arguments']>;
  targetStatus?: 'unsupported';
  expected: Omit<Label, 'locale' | 'messageId'>[];
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/icu-cardinal-ordinal-switch-v1/corpus.json',
    import.meta.url,
  ),
);
const expectedIds = [
  'cardinal-to-ordinal-fr',
  'ordinal-to-cardinal-de',
  'nested-retained-key-outside-match-does-not-compensate',
  'same-key-reused-in-second-locale',
  'two-independent-nested-transitions',
  'branch-order-and-category-spelling-only',
  'repeated-identity-is-uncertain',
  'unsupported-observation-is-uncertain',
  'absent-branch-is-uncertain',
];
const key = (label: Label) =>
  JSON.stringify([
    label.locale,
    label.messageId,
    label.branchPath,
    label.argument,
    label.sourceKind,
    label.targetKind,
  ]);

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ICU cardinal/ordinal switch corpus v1', () => {
  it('replays independent labels through the production comparator and scores exact transitions', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expected: Label[] = [];
    const actual: Label[] = [];
    const cleanActual: Label[] = [];
    for (const item of corpus.cases) {
      const source: FormatJsMessageObservation = {
        id: item.messageId,
        location: { file: 'source.messages', line: 1 },
        status: 'parsed',
        arguments: item.source,
      };
      const target: FormatJsMessageObservation = {
        id: item.messageId,
        location: { file: `${item.locale}.messages`, line: 1 },
        status: item.targetStatus ?? 'parsed',
        ...(item.targetStatus
          ? { reason: 'synthetic-unsupported-observation' }
          : { arguments: item.target ?? [] }),
      };
      const result = compareIcuSelectorKindDrift({
        targetLocale: item.locale,
        source: [source],
        target: [target],
        requiredMessageIds: [item.messageId],
        sourceComplete: true,
        targetComplete: true,
      });
      const labels = result.diagnostics
        .filter((diagnostic) => diagnostic.code === 'selector-kind-changed')
        .map((diagnostic): Label => ({
          locale: result.targetLocale,
          messageId: diagnostic.messageId,
          branchPath: [...(diagnostic.branchPath ?? [])],
          argument: diagnostic.argument!,
          sourceKind: diagnostic.sourceKind!,
          targetKind: diagnostic.targetKind!,
        }));
      const caseExpected = item.expected.map((label) => ({
        locale: item.locale,
        messageId: item.messageId,
        ...label,
      }));
      expect(labels, `${item.id}: labels`).toEqual(caseExpected);
      if (item.category === 'uncertain') expect(result.status, item.id).toBe('inconclusive');
      else expect(result.status, item.id).toBe('checked');
      if (item.category === 'supported') {
        expected.push(...caseExpected);
        actual.push(...labels);
      }
      if (item.category === 'clean') cleanActual.push(...labels);
    }

    expect(corpus.cases.filter(({ category }) => category === 'supported')).toHaveLength(5);
    expect(score(expected, actual)).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(cleanActual).toEqual([]);
    expect(cleanActual.length).toBe(0);
  });
});
