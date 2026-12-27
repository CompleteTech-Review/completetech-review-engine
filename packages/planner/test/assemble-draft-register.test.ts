import { describe, expect, it } from 'vitest';
import { assembleDraftRegister, type DraftRegisterInput } from '../src/assemble-draft-register.js';
import { parsePreviewText } from '../src/contract.js';
import { checkPlanCoverage } from '../src/plan-coverage.js';

const input = (): DraftRegisterInput => ({
  summary: 'Interview scope',
  statements: [
    { id: 'a', statement: 'Allow search', source: 'Interview 1', status: 'decided' },
    { id: 'b', statement: 'Consider filters', source: 'Interview 2', status: 'proposed' },
  ],
  assumptions: ['An index exists'],
  openQuestions: ['Which index?'],
});

describe('assembleDraftRegister', () => {
  it('preserves ordered text, sources and statuses and works with preview and coverage', () => {
    const draft = assembleDraftRegister(input());
    expect(draft.requirements).toEqual([
      { key: 'REQ-01', statement: 'Allow search', source: 'Interview 1', status: 'decided' },
      { key: 'REQ-02', statement: 'Consider filters', source: 'Interview 2', status: 'proposed' },
    ]);
    const preview = parsePreviewText(
      JSON.stringify({
        schema: 'ctr.planner.preview/v1',
        summary: draft.summary,
        requirements: draft.requirements,
        assumptions: draft.assumptions,
        openQuestions: draft.openQuestions,
        items: [{ key: 'TASK-01', title: 'Search', body: '', requirements: ['REQ-01'] }],
      }),
    ).document;
    expect(preview.requirements).toEqual(draft.requirements);
    expect(checkPlanCoverage(draft.requirements, preview.items).eligibleForApproval).toBe(true);
    expect(draft).not.toHaveProperty('approved');
  });

  it('retains identities across reorder, edits and insertion while reserving removed keys', () => {
    const original = assembleDraftRegister(input());
    const revised = assembleDraftRegister({
      ...input(),
      statements: [
        { id: 'new', statement: 'New', source: 'Interview 3', status: 'proposed' },
        { id: 'b', statement: 'Edited', source: 'Interview 4', status: 'decided' },
        input().statements[0]!,
      ],
      priorIdentities: [...original.identities, { id: 'retired', key: 'REQ-09' }],
    });
    expect(revised.requirements.map((r) => r.key)).toEqual(['REQ-10', 'REQ-02', 'REQ-01']);
    expect(revised.identities).toContainEqual({ id: 'retired', key: 'REQ-09' });
    expect(revised.requirements[1]).toMatchObject({
      statement: 'Edited',
      source: 'Interview 4',
      status: 'decided',
    });
  });

  it('transitions from two to three digits and rejects exhaustion', () => {
    const priorIdentities = [{ id: 'old', key: 'REQ-99' }];
    expect(
      assembleDraftRegister({ ...input(), priorIdentities }).requirements.map((r) => r.key),
    ).toEqual(['REQ-100', 'REQ-101']);
    expect(() =>
      assembleDraftRegister({ ...input(), priorIdentities: [{ id: 'old', key: 'REQ-999' }] }),
    ).toThrow();
    expect(
      assembleDraftRegister({
        ...input(),
        statements: [],
        priorIdentities: [{ id: 'old', key: 'REQ-999' }],
      }).requirements,
    ).toEqual([]);
  });

  it('refuses missing sources, duplicate identities and invalid or duplicate prior keys', () => {
    const base = input();
    expect(() =>
      assembleDraftRegister({ ...base, statements: [{ ...base.statements[0]!, source: '  ' }] }),
    ).toThrow();
    expect(() =>
      assembleDraftRegister({ ...base, statements: [base.statements[0]!, base.statements[0]!] }),
    ).toThrow();
    for (const priorIdentities of [
      [
        { id: 'a', key: 'REQ-01' },
        { id: 'b', key: 'REQ-01' },
      ],
      [
        { id: 'a', key: 'REQ-01' },
        { id: 'a', key: 'REQ-02' },
      ],
      [{ id: 'a', key: 'REQ-001' }],
    ])
      expect(() => assembleDraftRegister({ ...base, priorIdentities })).toThrow();
  });
});
