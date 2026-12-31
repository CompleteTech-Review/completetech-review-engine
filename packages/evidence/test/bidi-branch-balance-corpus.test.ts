import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  analyzeLocaleBidiIsolateBalance,
  type LocaleBidiIsolateDiagnostic as Diagnostic,
  type LocaleBidiIsolateInput,
  type LocaleBidiIsolateResult,
  type LocaleBidiMessage,
  type LocaleBidiSegment,
} from '../src/locale-bidi-isolate-balance.js';

interface Case {
  id: string;
  input: LocaleBidiIsolateInput;
  expected: Pick<LocaleBidiIsolateResult, 'status' | 'uncertainty' | 'diagnostics'>;
}

const ids = [
  'split-siblings',
  'repaired-siblings',
  'nested-alternatives',
  'successive-choices',
  'missing-outer-pdi',
  'nested-interpolation',
  'adjacent-messages',
  'ordinary-rtl',
  'incomplete-with-finding',
  'incomplete-without-finding',
];

function loadCases(): Case[] {
  const source = readFileSync(
    new URL(
      '../../../fixtures/evaluation/bidi-branch-balance-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  );
  expect(/[\u2066-\u2069]/u.test(source), 'escape isolate controls in JSON').toBe(false);
  let corpus: { version: number; cases: Case[] };
  try {
    corpus = JSON.parse(source);
  } catch {
    throw new Error('Invalid bidi corpus JSON');
  }
  expect(corpus.version === 1).toBe(true);
  // Only the known identifiers and numeric counts may appear in reports.
  expect(isDeepStrictEqual(corpus.cases.map((item) => item.id).sort(), [...ids].sort())).toBe(true);
  return corpus.cases;
}

type Part = { segment: LocaleBidiSegment; index: number };
const openers = new Map<string, NonNullable<Diagnostic['isolate']>>([
  ['\u2066', 'LRI'],
  ['\u2067', 'RLI'],
  ['\u2068', 'FSI'],
]);

// Check the hand-written labels independently. Fork the current stack at each
// choice and continue through the message suffix before assigning a full path.
function walk(message: LocaleBidiMessage): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  function visit(
    parts: Part[],
    selectors: string[],
    stack: { isolate: NonNullable<Diagnostic['isolate']>; segmentIndex: number }[],
    unmatched: number[],
  ) {
    for (const [offset, { segment, index }] of parts.entries()) {
      if (segment.kind === 'choice') {
        for (const branch of segment.branches) {
          const branchParts = branch.segments.map((child) => ({ segment: child, index }));
          visit(
            [...branchParts, ...parts.slice(offset + 1)],
            [...selectors, branch.selector],
            [...stack],
            [...unmatched],
          );
        }
        return;
      }
      if (segment.kind === 'interpolation') continue;
      for (const char of segment.value) {
        const isolate = openers.get(char);
        if (isolate) stack.push({ isolate, segmentIndex: index });
        if (char === '\u2069' && !stack.pop()) unmatched.push(index);
      }
    }
    const origin = {
      messageKey: message.key,
      location: message.location,
      ...(selectors.length ? { branchPath: selectors } : {}),
    };
    for (const segmentIndex of unmatched)
      diagnostics.push({ ...origin, code: 'unmatched-pdi', segmentIndex });
    for (const open of stack) diagnostics.push({ ...origin, code: 'unclosed-isolate', ...open });
  }
  visit(
    message.segments!.map((segment, index) => ({ segment, index })),
    [],
    [],
    [],
  );
  return diagnostics;
}

function match(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function metrics({ truePositives, extras, misses }: ReturnType<typeof match>) {
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives + extras ? truePositives / (truePositives + extras) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('LocaleGuard bidi branch balance corpus v1', () => {
  it('checks labels against an independent stack for each supplied path', () => {
    for (const { id, input, expected } of loadCases()) {
      const findings = input.messages.flatMap(walk);
      expect(match(findings, expected.diagnostics), id).toMatchObject({ extras: 0, misses: 0 });
    }
  });

  it('demonstrates how joining exclusive siblings hides both defects', () => {
    const { input } = loadCases().find(({ id }) => id === 'split-siblings')!;
    const message = input.messages[0]!;
    const joined = message.segments!.flatMap((part) =>
      part.kind === 'choice' ? part.branches.flatMap((branch) => branch.segments) : [part],
    );
    expect(walk(message).length).toBe(2);
    expect(walk({ ...message, segments: joined }).length).toBe(0);
  });

  it('checks exact static evidence for every case and scores only checked cases', () => {
    const total = { truePositives: 0, extras: 0, misses: 0 };
    let clean = 0;
    let uncertain = 0;
    for (const { id, input, expected } of loadCases()) {
      const result = analyzeLocaleBidiIsolateBalance(input);
      const { diagnostics, ...metadata } = result;
      expect(
        isDeepStrictEqual(metadata, {
          validatorVersion: '1.0.0',
          evidenceLevel: 'static_tool',
          status: expected.status,
          uncertainty: expected.uncertainty,
        }),
        id,
      ).toBe(true);
      const counts = match(diagnostics, expected.diagnostics);
      expect.soft(counts, id).toMatchObject({ extras: 0, misses: 0 });
      expect
        .soft(isDeepStrictEqual(diagnostics, expected.diagnostics), id + ' ordered evidence')
        .toBe(true);
      if (result.status === 'uncertain') {
        uncertain++;
        continue;
      }
      if (!expected.diagnostics.length) clean++;
      total.truePositives += counts.truePositives;
      total.extras += counts.extras;
      total.misses += counts.misses;
    }
    const report = { ...metrics(total), clean, uncertain };
    console.info('Bidi branch balance v1', report);
    expect(report).toEqual({
      truePositives: 9,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      clean: 3,
      uncertain: 2,
    });
  });

  it('penalizes a wrong sibling, a branch-local index and a repeated finding', () => {
    const { input, expected } = loadCases().find(({ id }) => id === 'split-siblings')!;
    const actual = analyzeLocaleBidiIsolateBalance(input).diagnostics;
    const [open, close] = expected.diagnostics;
    for (const wrong of [
      { ...open!, branchPath: ['other'] },
      { ...open!, segmentIndex: 0 },
    ]) {
      expect(metrics(match(actual, [wrong, close!]))).toEqual({
        truePositives: 1,
        extras: 1,
        misses: 1,
        precision: 0.5,
        recall: 0.5,
      });
    }
    expect(match([...actual, actual[0]!], expected.diagnostics)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
    });
  });
});
