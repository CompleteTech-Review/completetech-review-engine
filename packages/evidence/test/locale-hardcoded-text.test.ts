import { describe, expect, it } from 'vitest';
import {
  LOCALE_HARDCODED_TEXT_LIMITS,
  LOCALE_HARDCODED_TEXT_VERSION,
  detectHardcodedVisibleText,
  type HardcodedTextObservation,
  type LocaleHardcodedTextInput,
} from '../src/locale-hardcoded-text.js';

function obs(overrides: Partial<HardcodedTextObservation> = {}): HardcodedTextObservation {
  return {
    file: 'apps/web/src/components/SaveButton.tsx',
    range: {
      start: { line: 10, column: 5 },
      end: { line: 10, column: 16 },
    },
    text: 'Save changes',
    context: 'ui_text',
    localized: false,
    ...overrides,
  };
}

function baseInput(
  observations: readonly HardcodedTextObservation[],
  changedFiles: LocaleHardcodedTextInput['changedFiles'] = [
    { path: 'apps/web/src/components/SaveButton.tsx', lines: [{ start: 10, end: 12 }] },
  ],
): LocaleHardcodedTextInput {
  return { changedFiles, observations };
}

describe('detectHardcodedVisibleText', () => {
  it('emits static_tool diagnostic for changed visible text without copying the literal', () => {
    const secretText = 'Sensitive customer billing prompt';
    const result = detectHardcodedVisibleText(baseInput([obs({ text: secretText })]));

    expect(result.validatorVersion).toBe(LOCALE_HARDCODED_TEXT_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.unresolved).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'hardcoded-visible-text',
        file: 'apps/web/src/components/SaveButton.tsx',
        range: {
          start: { line: 10, column: 5 },
          end: { line: 10, column: 16 },
        },
        context: 'ui_text',
        matchedLines: [{ start: 10, end: 10 }],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(secretText);
  });

  it('detects multiline overlap with changed lines accurately', () => {
    const result = detectHardcodedVisibleText(
      baseInput(
        [
          obs({
            range: {
              start: { line: 8, column: 3 },
              end: { line: 14, column: 20 },
            },
            text: 'Line one\nLine two\nLine three',
            context: 'user_message',
          }),
        ],
        [
          {
            path: 'apps/web/src/components/SaveButton.tsx',
            lines: [
              { start: 9, end: 10 },
              { start: 13, end: 16 },
            ],
          },
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'hardcoded-visible-text',
        file: 'apps/web/src/components/SaveButton.tsx',
        range: {
          start: { line: 8, column: 3 },
          end: { line: 14, column: 20 },
        },
        context: 'user_message',
        matchedLines: [
          { start: 9, end: 10 },
          { start: 13, end: 14 },
        ],
      },
    ]);
  });

  it('ignores unchanged text in changed and unchanged files', () => {
    const result = detectHardcodedVisibleText(
      baseInput([
        obs({
          range: { start: { line: 2, column: 1 }, end: { line: 4, column: 10 } },
          text: 'Old heading',
        }),
        obs({
          file: 'apps/web/src/components/Other.tsx',
          range: { start: { line: 10, column: 1 }, end: { line: 10, column: 15 } },
          text: 'Untouched file text',
        }),
      ]),
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('deduplicates duplicate observations and sorts deterministically', () => {
    const duplicate = obs({
      file: 'apps/web/src/a.tsx',
      range: { start: { line: 5, column: 2 }, end: { line: 5, column: 9 } },
      context: 'ui_text',
    });
    const second = obs({
      file: 'apps/web/src/b.tsx',
      range: { start: { line: 1, column: 1 }, end: { line: 1, column: 8 } },
      context: 'accessible_label',
    });

    const result = detectHardcodedVisibleText(
      baseInput(
        [second, duplicate, { ...duplicate, text: 'Different body same span' }],
        [
          { path: 'apps/web/src/a.tsx', lines: [{ start: 1, end: 10 }] },
          { path: 'apps/web/src/b.tsx', lines: [{ start: 1, end: 10 }] },
        ],
      ),
    );

    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics.map((d) => [d.file, d.code])).toEqual([
      ['apps/web/src/a.tsx', 'hardcoded-visible-text'],
      ['apps/web/src/b.tsx', 'hardcoded-accessible-label'],
    ]);
  });

  it('reports a literal accessible label with hardcoded-accessible-label code', () => {
    const labelText = 'Close dialog';
    const result = detectHardcodedVisibleText(
      baseInput([obs({ text: labelText, context: 'accessible_label' })]),
    );

    expect(result.unresolved).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'hardcoded-accessible-label',
        file: 'apps/web/src/components/SaveButton.tsx',
        range: {
          start: { line: 10, column: 5 },
          end: { line: 10, column: 16 },
        },
        context: 'accessible_label',
        matchedLines: [{ start: 10, end: 10 }],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(labelText);
  });

  it('ignores localized content, whitespace-only text, and nonvisible identifiers', () => {
    const result = detectHardcodedVisibleText(
      baseInput([
        obs({ localized: true, text: 'button.save' }),
        obs({ text: '   \n\t  ', context: 'ui_text' }),
        obs({ text: 'btn-primary', context: 'identifier' }),
        obs({ localized: true, text: 'Close', context: 'accessible_label' }),
      ]),
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('keeps unknown visibility separate from confirmed literals', () => {
    const ambiguousText = 'Internal or user facing';
    const result = detectHardcodedVisibleText(
      baseInput([
        obs({ text: ambiguousText, context: 'unknown' }),
        obs({
          range: { start: { line: 11, column: 1 }, end: { line: 11, column: 12 } },
          text: 'Confirmed text',
          context: 'ui_text',
        }),
      ]),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('hardcoded-visible-text');
    expect(result.unresolved).toEqual([
      {
        code: 'unresolved-text-context',
        file: 'apps/web/src/components/SaveButton.tsx',
        range: {
          start: { line: 10, column: 5 },
          end: { line: 10, column: 16 },
        },
        context: 'unknown',
        matchedLines: [{ start: 10, end: 10 }],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(ambiguousText);
  });

  it('rejects malformed inputs, bounds violations, and never mutates input', () => {
    const input = baseInput([obs()]);
    const snapshot = structuredClone(input);
    detectHardcodedVisibleText(input);
    expect(input).toEqual(snapshot);

    expect(() => detectHardcodedVisibleText(baseInput([obs({ file: '../escape.tsx' })]))).toThrow();
    expect(() => detectHardcodedVisibleText(baseInput([obs({ file: '/abs/path.tsx' })]))).toThrow();
    expect(() =>
      detectHardcodedVisibleText(
        baseInput([
          obs({
            range: { start: { line: 12, column: 1 }, end: { line: 10, column: 1 } },
          }),
        ]),
      ),
    ).toThrow('invalid range');
    expect(() =>
      detectHardcodedVisibleText(
        baseInput([obs({ context: 'invalid' as HardcodedTextObservation['context'] })]),
      ),
    ).toThrow('invalid context');
    expect(() =>
      detectHardcodedVisibleText(
        baseInput([obs({ text: 'x'.repeat(LOCALE_HARDCODED_TEXT_LIMITS.maxTextLength + 1) })]),
      ),
    ).toThrow('resource limit');
    expect(() =>
      detectHardcodedVisibleText(baseInput(new Array<HardcodedTextObservation>(1))),
    ).toThrow('invalid input');
    expect(() =>
      detectHardcodedVisibleText({
        changedFiles: [{ path: '../bad.tsx', lines: [{ start: 1, end: 1 }] }],
        observations: [],
      }),
    ).toThrow();
  });
});
