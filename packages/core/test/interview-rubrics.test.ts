import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { AGENT_CATALOG } from '../src/agent-catalog.js';
import { AgentManifestV1Schema } from '../src/agent.js';
import {
  INTERVIEW_RUBRIC_AGENT_KEYS,
  InterviewRubricSchema,
  renderInterviewRound,
  resolveInterviewRubric,
} from '../src/interview-rubrics.js';

const manifestDir = new URL('../../../schemas/specialists/', import.meta.url);
const contentDir = new URL('../src/interview-rubrics/', import.meta.url);
const names = readdirSync(manifestDir).filter((name) => /^agent-.+\.v1\.json$/.test(name));
const manifests: unknown[] = names.map((name) =>
  JSON.parse(readFileSync(new URL(name, manifestDir), 'utf8')),
);
const keys = (values: readonly string[]) => [...values].sort();
const manifest = manifests.find((value) => (value as { key: string }).key === 'spec-trace')!;

describe('specialist interview rubric inventory', () => {
  it('offers SpecTrace decisions for workflows without a submission form', () => {
    const round = renderInterviewRound(manifest, 1)!;
    expect(round.body).not.toMatch(/\b(?:submi(?:t|ssion)|requests?|required fields)\b/i);
    const prompts = round.questions.map((question) => question.prompt);
    expect(prompts).toEqual([
      expect.stringMatching(/business rule/i),
      expect.stringMatching(/acceptance/i),
      expect.stringMatching(/workflow/i),
    ]);
  });

  it('matches exactly thirty unique catalog entries, manifests, modules and registrations', () => {
    const catalog = AGENT_CATALOG.map((entry) => entry.key);
    const parsed = manifests.map((item) => AgentManifestV1Schema.parse(item));
    const moduleKeys = readdirSync(contentDir)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => name.slice(0, -3));
    for (const list of [
      catalog,
      parsed.map((item) => item.key),
      moduleKeys,
      INTERVIEW_RUBRIC_AGENT_KEYS,
    ]) {
      expect(list).toHaveLength(30);
      expect(new Set(list).size).toBe(30);
      expect(keys(list)).toEqual(keys(catalog));
    }
    for (const item of parsed) {
      const rubric = resolveInterviewRubric(item);
      expect(rubric).not.toBeNull();
      expect(rubric?.agentKey).toBe(item.key);
      expect(InterviewRubricSchema.safeParse(rubric).success).toBe(true);
    }
  });

  it('rejects missing, malformed, stale, unknown and cross-agent references', () => {
    const base = structuredClone(manifest) as Record<string, unknown>;
    for (const ref of [
      undefined,
      null,
      {},
      { key: 'spec-trace-interview-rubric', version: '0.0.0' },
      { key: 'unknown-interview-rubric', version: '0.1.0' },
      { key: 'arch-guard-interview-rubric', version: '0.1.0' },
      { key: 'spec-trace-interview-rubric', version: '0.1.0', extra: true },
    ]) {
      expect(resolveInterviewRubric({ ...base, interviewRubricRef: ref })).toBeNull();
    }
    expect(resolveInterviewRubric({ ...base, key: 'unknown' })).toBeNull();
    expect(resolveInterviewRubric({ ...base, version: 'invalid' })).toBeNull();
    expect(resolveInterviewRubric(null)).toBeNull();
  });

  it('validates bounds, labels, distinct options, questions and recommendations', () => {
    const rubric = resolveInterviewRubric(manifest)!;
    const malformed = structuredClone(rubric) as z.infer<typeof InterviewRubricSchema>;
    malformed.questions[0]!.options[1].text = malformed.questions[0]!.options[0].text;
    expect(InterviewRubricSchema.safeParse(malformed).success).toBe(false);
    malformed.questions[0]!.options[1].text = 'Different option';
    malformed.questions[0]!.options[3].text = 'Maybe';
    expect(InterviewRubricSchema.safeParse(malformed).success).toBe(false);
    malformed.questions[0]!.options[3].text = 'Not sure';
    malformed.questions[0]!.options[0].label = 'Caution';
    expect(InterviewRubricSchema.safeParse(malformed).success).toBe(false);
    expect(InterviewRubricSchema.safeParse({ ...rubric, questions: [] }).success).toBe(false);
    expect(
      InterviewRubricSchema.safeParse({
        ...rubric,
        questions: [...rubric.questions, ...rubric.questions],
      }).success,
    ).toBe(false);
    expect(
      InterviewRubricSchema.safeParse({ ...rubric, scopeSignals: ['x'.repeat(181), 'different'] })
        .success,
    ).toBe(false);
    expect(InterviewRubricSchema.safeParse({ ...rubric, recommendations: [] }).success).toBe(false);
  });

  it('renders bounded planner-compatible checkbox lines and immutable results', () => {
    for (const item of manifests) {
      const rubric = resolveInterviewRubric(item)!;
      const round = renderInterviewRound(item, 1)!;
      expect(round.questions).toHaveLength(rubric.questions.length);
      expect(round.questions.length).toBeLessThanOrEqual(3);
      expect(Buffer.byteLength(round.body)).toBeLessThanOrEqual(65536);
      expect(Object.isFrozen(rubric.questions[0]!.options[0])).toBe(true);
      expect(Object.isFrozen(round.questions[0]!.options[0])).toBe(true);
      for (const [index, question] of round.questions.entries()) {
        const lines = round.body.split('\n');
        const start = lines.indexOf(`Question ${question.question}: ${question.prompt}`);
        expect(start).toBeGreaterThanOrEqual(0);
        question.options.forEach((option, offset) => {
          expect(lines[start + offset + 1]).toBe(
            `- [ ] ${question.question}${option.key} ${option.text}`,
          );
          expect(option.text.length).toBeLessThanOrEqual(1000);
          expect(option.text).toContain(rubric.questions[index]!.options[offset]!.reason);
        });
        expect(lines[start + question.options.length + 2]).toBe(
          `Why it matters ${rubric.questions[index]!.whyItMatters}`,
        );
      }
      expect(renderInterviewRound(item, 1000 - rubric.questions.length)).not.toBeNull();
      expect(renderInterviewRound(item, 1001 - rubric.questions.length)).toBeNull();
    }
    for (const invalid of [0, -1, 1.5, NaN, Infinity, 999])
      expect(renderInterviewRound(manifest, invalid)).toBeNull();
  });
});
