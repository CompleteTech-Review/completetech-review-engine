import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectHardcodedLabelRegressions,
  type CurrentLabelObservation,
  type PriorLabelReference,
  type LocaleLabelRegressionInput,
} from '../src/locale-hardcoded-label-regression.js';

const file = 'apps/web/src/controls.tsx';
const range = { start: { line: 8, column: 4 }, end: { line: 8, column: 30 } };

function input(overrides: Partial<LocaleLabelRegressionInput> = {}): LocaleLabelRegressionInput {
  return {
    changedFiles: [{ path: file, lines: [{ start: 1, end: 30 }] }],
    priorComplete: true,
    currentComplete: true,
    priorReferences: [
      { elementId: 'save-control', attribute: 'aria-label', translationId: 'actions.save' },
    ],
    currentObservations: [
      {
        elementId: 'save-control',
        attribute: 'aria-label',
        file,
        range,
        kind: 'literal',
        text: 'Save',
      },
    ],
    ...overrides,
  };
}

describe('detectHardcodedLabelRegressions', () => {
  it('reports a literal replacing a confirmed translation reference without serializing its content', () => {
    const literal = 'Private account recovery phrase';
    const result = detectHardcodedLabelRegressions(
      input({
        currentObservations: [
          {
            elementId: 'save-control',
            attribute: 'aria-label',
            file,
            range,
            kind: 'literal',
            text: literal,
          },
        ],
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'hardcoded-label-replacement',
        elementId: 'save-control',
        translationId: 'actions.save',
        attribute: 'aria-label',
        file,
        range,
        context: 'accessible_label',
        matchedLines: [{ start: 8, end: 8 }],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(literal);
  });

  it('does not report identical visible and accessible text or translated adjacent controls', () => {
    const result = detectHardcodedLabelRegressions(
      input({
        priorReferences: [
          { elementId: 'icon-save', attribute: 'aria-label', translationId: 'actions.save' },
          { elementId: 'save-text', attribute: 'text', translationId: 'actions.save' },
        ],
        currentObservations: [
          {
            elementId: 'icon-save',
            attribute: 'aria-label',
            file,
            range,
            kind: 'localized',
            translationId: 'actions.save',
          },
          {
            elementId: 'save-text',
            attribute: 'text',
            file,
            range,
            kind: 'localized',
            translationId: 'actions.save',
          },
        ],
      }),
    ).diagnostics;
    expect(result).toEqual([]);
  });

  it('keeps a visible translation match separate from an identical accessible literal', () => {
    const sharedText = 'Save';
    const result = detectHardcodedLabelRegressions(
      input({
        priorReferences: [
          { elementId: 'save-control', attribute: 'text', translationId: 'actions.save' },
        ],
        currentObservations: [
          {
            elementId: 'save-control',
            attribute: 'text',
            file,
            range,
            kind: 'localized',
            translationId: 'actions.save',
          },
          {
            elementId: 'save-control',
            attribute: 'aria-label',
            file,
            range,
            kind: 'literal',
            text: sharedText,
          },
        ],
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('matches stable element and attribute across moves and multiline attributes', () => {
    const result = detectHardcodedLabelRegressions(
      input({
        currentObservations: [
          {
            elementId: 'save-control',
            attribute: 'aria-label',
            file,
            range: { start: { line: 8, column: 4 }, end: { line: 12, column: 18 } },
            kind: 'literal',
            text: 'Save\nchanges',
          },
        ],
      }),
    );
    expect(result.diagnostics[0]?.range.end.line).toBe(12);
    expect(result.diagnostics[0]?.elementId).toBe('save-control');
  });

  it('excludes missing labels, dynamic expressions, identifiers, empty literals, and unchanged literals', () => {
    const currentObservations: CurrentLabelObservation[] = [
      { elementId: 'save-control', attribute: 'aria-label', file, range, kind: 'missing' as const },
      { elementId: 'save-control', attribute: 'aria-label', file, range, kind: 'dynamic' as const },
      {
        elementId: 'save-control',
        attribute: 'aria-label',
        file,
        range,
        kind: 'identifier' as const,
        text: 'button.save',
      },
      {
        elementId: 'save-control',
        attribute: 'aria-label',
        file,
        range,
        kind: 'literal' as const,
        text: '',
      },
      {
        elementId: 'save-control',
        attribute: 'aria-label',
        file,
        range: { start: { line: 40, column: 1 }, end: { line: 40, column: 9 } },
        kind: 'literal' as const,
        text: 'Save',
      },
    ];
    expect(detectHardcodedLabelRegressions(input({ currentObservations })).diagnostics).toEqual([]);
  });

  it('suppresses all claims when either extraction is incomplete', () => {
    expect(detectHardcodedLabelRegressions(input({ currentComplete: false })).diagnostics).toEqual(
      [],
    );
    expect(detectHardcodedLabelRegressions(input({ priorComplete: false })).diagnostics).toEqual(
      [],
    );
  });

  it('deduplicates and orders diagnostics independent of input order', () => {
    const one: CurrentLabelObservation = {
      elementId: 'z-control',
      attribute: 'aria-label',
      file,
      range,
      kind: 'literal' as const,
      text: 'Z',
    };
    const two: CurrentLabelObservation = {
      elementId: 'a-control',
      attribute: 'title',
      file,
      range,
      kind: 'literal' as const,
      text: 'A',
    };
    const base = input({
      priorReferences: [
        { elementId: 'z-control', attribute: 'aria-label', translationId: 'z.key' },
        { elementId: 'a-control', attribute: 'title', translationId: 'a.key' },
      ] satisfies PriorLabelReference[],
    });
    const forward = detectHardcodedLabelRegressions({
      ...base,
      currentObservations: [one, two, one],
    });
    const reverse = detectHardcodedLabelRegressions({
      ...base,
      currentObservations: [one, two, one].reverse(),
    });
    expect(forward).toEqual(reverse);
    expect(forward.diagnostics.map(({ elementId }) => elementId)).toEqual([
      'a-control',
      'z-control',
    ]);
  });

  it('scores the labeled v1 fixture with exact location and identity matching', () => {
    const path = fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/locale-hardcoded-label-regression-v1.json',
        import.meta.url,
      ),
    );
    const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
      version: number;
      cases: Array<LocaleLabelRegressionInput & { id: string; expected: unknown[] }>;
    };
    expect(corpus.version).toBe(1);
    const remaining = corpus.cases.flatMap(({ expected }) => expected);
    let truePositives = 0;
    for (const item of corpus.cases) {
      const actual = detectHardcodedLabelRegressions(item).diagnostics;
      for (const diagnostic of actual) {
        const index = remaining.findIndex(
          (expected) => JSON.stringify(expected) === JSON.stringify(diagnostic),
        );
        if (index >= 0) {
          truePositives++;
          remaining.splice(index, 1);
        }
      }
    }
    expect({
      truePositives,
      extras:
        corpus.cases.reduce(
          (sum, item) => sum + detectHardcodedLabelRegressions(item).diagnostics.length,
          0,
        ) - truePositives,
      misses: remaining.length,
    }).toEqual({ truePositives: 1, extras: 0, misses: 0 });
  });
});
