import { describe, expect, it } from 'vitest';
import {
  reviseDraft,
  type DraftRequirement,
  type RequirementVerdict,
} from '../src/draft-corrections.js';

const requirements: readonly DraftRequirement[] = [
  { key: 'REQ-01', description: 'One', source: 'a1', status: 'decided' },
  { key: 'REQ-02', description: 'Two', source: 'a2', status: 'decided' },
  { key: 'REQ-03', description: 'Three', source: 'a1', status: 'proposed' },
];
const verdicts: readonly RequirementVerdict[] = [
  { key: 'REQ-01', verdict: 'supported' },
  { key: 'REQ-02', verdict: 'unsupported' },
  {
    key: 'REQ-03',
    verdict: 'contradiction',
    correction: { description: 'Corrected', answerRef: 'a2' },
  },
];

describe('draft corrections', () => {
  it('revises mixed verdicts without mutating input and requires another verification', () => {
    const input = structuredClone({ requirements, verdicts, answers: ['a1', 'a2'] });
    const before = structuredClone(input);
    const result = reviseDraft(input.requirements, input.answers, input.verdicts);
    expect(input).toEqual(before);
    expect(result.requirements).toEqual([
      requirements[0],
      { ...requirements[1], status: 'proposed' },
      { ...requirements[2], description: 'Corrected', source: 'a2' },
    ]);
    expect(result.movedKeys).toEqual(['REQ-02']);
    expect(result.unresolvedKeys).toEqual([]);
    expect(result.requiresVerification).toBe(true);
    expect(result.publishable).toBe(false);
    expect(result.requirements[0]).not.toBe(input.requirements[0]);
  });

  it('blocks unresolved contradictions including absent, blank, and unknown-reference corrections', () => {
    for (const correction of [
      undefined,
      { description: 'New', answerRef: 'unknown' },
      { description: ' ', answerRef: 'a1' },
      { description: 'New', answerRef: '' },
    ]) {
      const result = reviseDraft(
        [requirements[0]!],
        ['a1'],
        [{ key: 'REQ-01', verdict: 'contradiction', correction }],
      );
      expect(result.requirements).toEqual([requirements[0]]);
      expect(result.unresolvedKeys).toEqual(['REQ-01']);
      expect(result.publishable).toBe(false);
    }
  });

  it('allows an unchanged completely supported draft and does not move already proposed requirements', () => {
    const result = reviseDraft(
      [requirements[2]!],
      ['a1'],
      [{ key: 'REQ-03', verdict: 'unsupported' }],
    );
    expect(result.movedKeys).toEqual([]);
    expect(result.requiresVerification).toBe(false);
    expect(result.publishable).toBe(true);
    expect(
      reviseDraft([requirements[0]!], ['a1'], [{ key: 'REQ-01', verdict: 'supported' }])
        .publishable,
    ).toBe(true);
  });

  it('rejects unknown, repeated, missing and ambiguous requirement keys', () => {
    expect(() =>
      reviseDraft(requirements, [], [{ key: 'REQ-99', verdict: 'supported' }]),
    ).toThrow();
    expect(() =>
      reviseDraft(
        [requirements[0]!],
        [],
        [
          { key: 'REQ-01', verdict: 'supported' },
          { key: 'REQ-01', verdict: 'unsupported' },
        ],
      ),
    ).toThrow();
    expect(() => reviseDraft(requirements, [], [])).toThrow();
    expect(() =>
      reviseDraft(
        [requirements[0]!, requirements[0]!],
        [],
        [{ key: 'REQ-01', verdict: 'supported' }],
      ),
    ).toThrow();
  });

  it('requires re-verification even when an explicit correction repeats the existing text', () => {
    const result = reviseDraft(
      [requirements[0]!],
      ['a1'],
      [
        {
          key: 'REQ-01',
          verdict: 'contradiction',
          correction: { description: 'One', answerRef: 'a1' },
        },
      ],
    );
    expect(result.requiresVerification).toBe(true);
    expect(result.publishable).toBe(false);
  });
});
