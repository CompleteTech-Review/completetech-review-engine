import { buildCleanCodePrompt, checkProviderRequest } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { architectureQualityContracts } from '../src/rubrics/architecture-quality.js';

const context = 'PR context 🧪\nunchanged bytes: e\u0301';
const base = {
  id: 'finding-1',
  fingerprint: 'fingerprint-1',
  title: 'Concrete issue',
  body: 'Observed at src/example.ts:4; this affects callers.',
  severity: 'medium' as const,
  evidenceLevel: 'model_inferred' as const,
  confidence: 0.8,
  file: 'src/example.ts',
  line: 4,
  status: 'open' as const,
  headSha: 'a'.repeat(40),
};

function checkedSchema(fields: z.ZodRawShape) {
  const schema = z
    .object({
      id: z.string(),
      fingerprint: z.string(),
      title: z.string(),
      body: z.string(),
      severity: z.enum(['blocker', 'high', 'medium', 'low', 'info']),
      evidenceLevel: z.enum([
        'model_inferred',
        'static_tool',
        'test_reproduced',
        'runtime_verified',
      ]),
      confidence: z.number(),
      file: z.string(),
      line: z.number().optional(),
      status: z.string(),
      headSha: z.string(),
      agentId: z.literal('arch-guard'),
      ...fields,
    })
    .array();
  return checkProviderRequest(
    'test-provider',
    { streaming: false, structuredOutput: true },
    {
      model: 'test-model',
      messages: [
        {
          role: 'user',
          content: context + architectureQualityContracts['arch-guard'].suffix(context),
        },
      ],
      maxOutputTokens: 100,
      structuredOutput: { name: 'findings', schema },
    },
    'invoke',
  )!.schema;
}

describe('architecture quality rubric contracts', () => {
  it('matches both manifest rubric references and preserves the exact Unicode context prefix', () => {
    expect(architectureQualityContracts['arch-guard'].rubricRef).toEqual({
      key: 'arch-guard-review-rubric',
      version: '0.1.0',
    });
    expect(architectureQualityContracts['clean-code'].rubricRef).toEqual({
      key: 'clean-code-review-rubric',
      version: '0.1.0',
    });
    for (const contract of Object.values(architectureQualityContracts)) {
      const suffix = contract.suffix(context);
      expect((context + suffix).slice(0, context.length)).toBe(context);
      expect(suffix.startsWith('\n\n')).toBe(true);
      expect(() => contract.suffix('')).toThrow();
    }
    expect(architectureQualityContracts['clean-code'].suffix(context)).toBe(
      buildCleanCodePrompt(context).slice(context.length),
    );
  });

  it.each([
    'dependency-violation',
    'dependency-cycle',
    'unnecessary-coupling',
    'refactoring-recommendation',
  ] as const)('accepts architecture type %s in provider wire shape and domain parser', (type) => {
    const row = {
      ...base,
      agentId: 'arch-guard',
      architecture: { type, affectedComponents: ['api'], recommendation: 'Reduce the coupling.' },
    };
    const schema = checkedSchema({ ...architectureQualityContracts['arch-guard'].fields });
    expect(schema.parse([row])).toEqual([row]);
    expect(architectureQualityContracts['arch-guard'].parse([row])).toEqual([row]);
  });

  it('rejects empty component names and the unsupported boundary-violation alias', () => {
    const parse = architectureQualityContracts['arch-guard'].parse;
    const row = {
      ...base,
      agentId: 'arch-guard',
      architecture: {
        type: 'dependency-violation',
        affectedComponents: ['api'],
        recommendation: 'Split it.',
      },
    };
    expect(() =>
      parse([{ ...row, architecture: { ...row.architecture, affectedComponents: ['  '] } }]),
    ).toThrow();
    expect(() =>
      parse([{ ...row, architecture: { ...row.architecture, type: 'boundary-violation' } }]),
    ).toThrow();
  });

  it('rejects extra fields and free-text verdicts on extended rows', () => {
    const row = {
      ...base,
      agentId: 'arch-guard',
      verdict: 'approve',
      architecture: {
        type: 'dependency-cycle',
        affectedComponents: ['worker'],
        recommendation: 'Break the cycle.',
      },
    };
    expect(() => architectureQualityContracts['arch-guard'].parse([row])).toThrow();
  });

  it('round trips CleanCode model evidence with a summary and rejects mismatches or stronger evidence', () => {
    const contract = architectureQualityContracts['clean-code'];
    const row = {
      ...base,
      agentId: 'clean-code',
      findingType: 'duplicate-logic',
      evidence: {
        source: 'model',
        evidenceLevel: 'model_inferred',
        tier: 0,
        summary: 'The repeated branches appear equivalent.',
      },
    };
    const wire = z
      .object({
        id: z.string(),
        fingerprint: z.string(),
        title: z.string(),
        body: z.string(),
        severity: z.enum(['blocker', 'high', 'medium', 'low', 'info']),
        evidenceLevel: z.enum([
          'model_inferred',
          'static_tool',
          'test_reproduced',
          'runtime_verified',
        ]),
        confidence: z.number(),
        file: z.string(),
        line: z.number().optional(),
        status: z.string(),
        headSha: z.string(),
        agentId: z.literal('clean-code'),
        ...contract.fields,
      })
      .array();
    const checked = checkProviderRequest(
      'test-provider',
      { streaming: false, structuredOutput: true },
      {
        model: 'test-model',
        messages: [{ role: 'user', content: context + contract.suffix(context) }],
        maxOutputTokens: 100,
        structuredOutput: { name: 'clean-code-findings', schema: wire },
      },
      'invoke',
    )!.schema;
    expect(contract.parse(checked.parse([row]))).toEqual([
      { ...row, evidence: { ...row.evidence, details: {} } },
    ]);
    expect(() =>
      contract.parse([
        {
          ...row,
          evidenceLevel: 'static_tool',
          evidence: { ...row.evidence, evidenceLevel: 'static_tool' },
        },
      ]),
    ).toThrow();
    expect(() =>
      contract.parse([{ ...row, evidence: { ...row.evidence, summary: ' ' } }]),
    ).toThrow();
    expect(() => contract.parse([{ ...row, evidenceLevel: 'static_tool' }])).toThrow();
    expect(() => contract.parse([{ ...row, verdict: 'block' }])).toThrow();
  });
});
