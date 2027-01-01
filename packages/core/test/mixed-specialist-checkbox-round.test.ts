import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  renderInterviewQuestionSelection,
  renderInterviewRound,
  resolveInterviewRubric,
} from '../src/interview-rubrics.js';

const manifestDir = new URL('../../../schemas/specialists/', import.meta.url);
const manifests: unknown[] = readdirSync(manifestDir)
  .filter((name) => /^agent-.+\.v1\.json$/.test(name))
  .map((name) => JSON.parse(readFileSync(new URL(name, manifestDir), 'utf8')));
const byKey = (key: string) => manifests.find((item) => (item as { key: string }).key === key)!;

describe('mixed specialist checkbox rounds', () => {
  it('preserves caller ordering, specialist ownership, labels, reasons and explanations', () => {
    const first = byKey('arch-guard');
    const second = byKey('spec-trace');
    const round = renderInterviewQuestionSelection(
      [
        { manifest: first, questionIndex: 1 },
        { manifest: second, questionIndex: 0 },
        { manifest: first, questionIndex: 0 },
      ],
      41,
    )!;
    expect(
      round.questions.map(({ question, position, specialistId }) => [
        question,
        position,
        specialistId,
      ]),
    ).toEqual([
      [41, 1, 'arch-guard'],
      [42, 2, 'spec-trace'],
      [43, 3, 'arch-guard'],
    ]);
    expect(round.questions.every((item) => item.options.length === 4)).toBe(true);
    const selected = [
      { manifest: first, questionIndex: 1 },
      { manifest: second, questionIndex: 0 },
      { manifest: first, questionIndex: 0 },
    ];
    selected.forEach(({ manifest, questionIndex }, index) => {
      const source = resolveInterviewRubric(manifest)!.questions[questionIndex]!;
      const rendered = round.questions[index]!;
      expect(rendered.prompt).toBe(source.prompt);
      expect(round.body).toContain(`Question ${rendered.question}: ${source.prompt}`);
      source.options.forEach((option, optionIndex) => {
        expect(rendered.options[optionIndex]!.text).toBe(
          `${option.text} (${option.label}) ${option.reason}`,
        );
        expect(round.body).toContain(
          `- [ ] ${rendered.question}${String.fromCharCode(65 + optionIndex)} ${option.text} (${option.label}) ${option.reason}`,
        );
      });
      expect(round.body).toContain(`Why it matters ${source.whyItMatters}`);
      expect(round.body).toContain(`- [ ] ${rendered.question}D Not sure (Standard practice)`);
    });
  });

  it('matches legacy single rubric rendering byte for byte', () => {
    for (const manifest of manifests) {
      const legacy = renderInterviewRound(manifest, 17)!;
      const selection = renderInterviewQuestionSelection(
        legacy.questions.map((_, questionIndex) => ({ manifest, questionIndex })),
        17,
      )!;
      expect(selection).toEqual(legacy);
      expect(Buffer.from(selection.body).equals(Buffer.from(legacy.body))).toBe(true);
    }
  });

  it('numbers mixed questions consecutively through 999', () => {
    const round = renderInterviewQuestionSelection(
      [
        { manifest: byKey('arch-guard'), questionIndex: 0 },
        { manifest: byKey('spec-trace'), questionIndex: 1 },
        { manifest: byKey('arch-guard'), questionIndex: 2 },
      ],
      997,
    );
    expect(round?.questions.map((item) => item.question)).toEqual([997, 998, 999]);
    expect(
      renderInterviewQuestionSelection(
        [
          { manifest: byKey('arch-guard'), questionIndex: 0 },
          { manifest: byKey('spec-trace'), questionIndex: 1 },
          { manifest: byKey('arch-guard'), questionIndex: 2 },
        ],
        998,
      ),
    ).toBeNull();
  });

  it('rejects invalid batches wholly', () => {
    const manifest = byKey('arch-guard');
    const stale = {
      ...(manifest as Record<string, unknown>),
      interviewRubricRef: { key: 'arch-guard-interview-rubric', version: '0.0.0' },
    };
    const valid = { manifest, questionIndex: 0 };
    for (const selection of [
      [],
      [valid, valid],
      [valid, { manifest, questionIndex: -1 }],
      [valid, { manifest, questionIndex: 3 }],
      [valid, { manifest: stale, questionIndex: 0 }],
      [valid, { manifest: byKey('spec-trace') } as never],
      [valid, valid, valid, valid],
    ]) {
      expect(renderInterviewQuestionSelection(selection as never, 1)).toBeNull();
    }
  });
});
