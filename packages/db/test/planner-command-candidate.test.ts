import { describe, expect, it } from 'vitest';
import { isPlannerCommandCandidate } from '../src/planner-store.js';

describe('planner command candidate routing', () => {
  it.each([
    '/answer 5A 6C',
    '/answer 5 text',
    '/write',
    '/approve-plan',
    '/answer5A6C',
    '/write1 synthetic-argument',
    '/approve-plan1 synthetic-argument',
    '/answer: 5A',
    '/write/extra',
    '/approve-plan\u0000synthetic-argument',
    '\r\n   /answer5A6C',
  ])('routes a reserved command or malformed argument boundary %j', (source) => {
    expect(isPlannerCommandCandidate(source)).toBe(true);
  });

  it.each([
    '',
    'Ordinary discussion',
    'Please /answer5A6C',
    'Discussion first\n\n/answer5A6C',
    '> /answer5A6C',
    '`/answer5A6C`',
    '```text\n/answer5A6C\n```',
    '    /answer5A6C',
    '\t/answer5A6C',
    '  \t/answer5A6C',
    '/answers',
    '/writer',
    '/write-up',
    '/write_extra',
    '/approve-plans',
    '/answeré',
    '/answer\u0301',
    '/unrelated 5A',
    '/ANSWER5A6C',
  ])('ignores discussion, examples and unrelated slash commands %j', (source) => {
    expect(isPlannerCommandCandidate(source)).toBe(false);
  });

  it('retains the byte limit and refuses non-string input without coercion', () => {
    expect(isPlannerCommandCandidate('/answer ' + 'é'.repeat(131069))).toBe(false);
    expect(isPlannerCommandCandidate({ toString: () => '/answer5A6C' } as unknown as string)).toBe(
      false,
    );
  });
});
