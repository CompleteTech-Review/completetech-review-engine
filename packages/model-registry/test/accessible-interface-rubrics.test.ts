import { describe, expect, it } from 'vitest';
import { checkProviderRequest } from '@ctr/core';
import { z } from 'zod';
import { accessibleInterfaceContracts } from '../src/rubrics/accessible-interface.js';

const headSha = 'a'.repeat(40);
const base = {
  id: 'finding-1',
  fingerprint: 'fingerprint-1',
  title: 'A concrete issue',
  body: 'The changed interface causes an observable problem.',
  severity: 'medium' as const,
  evidenceLevel: 'model_inferred' as const,
  confidence: 0.8,
  file: 'src/view.tsx',
  status: 'open' as const,
  headSha,
};

describe('accessible interface rubric wire contracts', () => {
  it('keeps an unchanged Unicode context prefix and compiles the declarative wire schema', () => {
    const context = 'ctr-shared-pr-context-v1\nRésumé 🧭 שלום\n';
    const contract = accessibleInterfaceContracts['access-first'];
    expect(contract.suffix(context).startsWith(context)).toBe(true);
    const responseSchema = z.object({
      findings: z.array(
        z.object({
          id: z.string(),
          fingerprint: z.string(),
          title: z.string(),
          body: z.string(),
          severity: z.enum(['blocker', 'high', 'medium', 'low', 'info']),
          confidence: z.number(),
          file: z.string(),
          line: z.number().optional(),
          headSha: z.string(),
          ...contract.fields,
        }),
      ),
    });
    expect(() =>
      checkProviderRequest(
        'mock',
        { streaming: true, structuredOutput: true },
        {
          model: 'mock',
          messages: [
            { role: 'user', content: context },
            { role: 'user', content: contract.suffix(context) },
          ],
          structuredOutput: { name: 'accessible-interface', schema: responseSchema },
        },
        'invoke',
      ),
    ).not.toThrow();
  });

  it('round trips all four complete domain finding shapes with rubric references aligned', () => {
    const cases = [
      [
        'access-first',
        {
          agentId: 'access-first',
          findingType: 'keyboard',
          evidence: { source: 'model', tier: 0 },
          wcag: ['2.1.1'],
          remediation: 'Make the control keyboard operable.',
        },
      ],
      [
        'visual-guard',
        {
          agentId: 'visual-guard',
          findingType: 'layout-defect',
          recommendation: 'Keep the content within the viewport.',
        },
      ],
      [
        'journey-wise',
        {
          agentId: 'journey-wise',
          findingType: 'missing-feedback',
          recommendation: 'Show submission progress.',
        },
      ],
      [
        'locale-guard',
        {
          agentId: 'locale-guard',
          findingType: 'missing-translation',
          recommendation: 'Add the missing locale message.',
        },
      ],
    ] as const;
    const refs = {
      'access-first': 'access-first-review-rubric',
      'visual-guard': 'visual-guard-review-rubric',
      'journey-wise': 'journey-wise-review-rubric',
      'locale-guard': 'locale-guard-review-rubric',
    };
    for (const [agent, extra] of cases) {
      const row = { ...base, ...extra };
      expect(accessibleInterfaceContracts[agent].rubricRef).toEqual({
        key: refs[agent],
        version: '0.1.0',
      });
      expect(accessibleInterfaceContracts[agent].parse([row])).toEqual([row]);
    }
  });

  it('rejects keyboard or contrast without required WCAG and remediation, and malformed WCAG references', () => {
    const contract = accessibleInterfaceContracts['access-first'];
    const row = {
      ...base,
      agentId: 'access-first',
      evidenceLevel: 'model_inferred',
      status: 'open',
      findingType: 'keyboard',
      evidence: { source: 'model', tier: 0 },
      wcag: ['2.1.1'],
      remediation: 'Make the control keyboard operable.',
    };
    expect(contract.parse([row])).toHaveLength(1);
    expect(contract.parse([{ ...row, findingType: 'contrast', wcag: ['1.4.3'] }])).toHaveLength(1);
    expect(() => contract.parse([{ ...row, findingType: 'contrast', wcag: undefined }])).toThrow();
    expect(() => contract.parse([{ ...row, wcag: ['2.1'] }])).toThrow();
    expect(() => contract.parse([{ ...row, wcag: ['9.1.1'] }])).toThrow();
    expect(() => contract.parse([{ ...row, remediation: '' }])).toThrow();
  });

  it('rejects swapped kinds, missing locale recommendation, decisions, elevated evidence and more than 100 rows', () => {
    const visual = {
      ...base,
      agentId: 'visual-guard',
      evidenceLevel: 'model_inferred',
      status: 'open',
      findingType: 'layout-defect',
      recommendation: 'Correct the layout constraint.',
    };
    expect(() =>
      accessibleInterfaceContracts['visual-guard'].parse([
        { ...visual, findingType: 'workflow-friction' },
      ]),
    ).toThrow();
    const locale = {
      ...base,
      agentId: 'locale-guard',
      evidenceLevel: 'model_inferred',
      status: 'open',
      findingType: 'missing-translation',
      recommendation: 'Add the translation.',
    };
    expect(() =>
      accessibleInterfaceContracts['locale-guard'].parse([
        { ...locale, recommendation: undefined },
      ]),
    ).toThrow();
    expect(() =>
      accessibleInterfaceContracts['locale-guard'].parse([{ ...locale, verdict: 'approve' }]),
    ).toThrow();
    expect(() =>
      accessibleInterfaceContracts['locale-guard'].parse([
        { ...locale, evidenceLevel: 'static_tool' },
      ]),
    ).toThrow();
    expect(() =>
      accessibleInterfaceContracts['locale-guard'].parse(Array.from({ length: 101 }, () => locale)),
    ).toThrow();
  });
});
