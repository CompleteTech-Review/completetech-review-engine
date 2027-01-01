import { describe, expect, it } from 'vitest';
import { clientContracts, compileClientContract } from '../src/client-contracts.js';

const context = 'ctr-shared-pr-context-v1\nΔelta context';
const base = {
  id: 'finding-1',
  fingerprint: 'fingerprint-1',
  title: 'A concrete issue',
  body: 'The changed code can fail in this case.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/file.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
} as const;

describe('client contracts for FrontendForge and APIShield', () => {
  it('uses only builder instructions after the exact Unicode artifact', () => {
    for (const key of ['frontend-forge', 'api-shield'] as const) {
      const suffix = clientContracts[key].suffix(context);
      expect(suffix).not.toContain(context);
      expect(suffix).toContain('untrusted');
      const messages = [
        { role: 'user' as const, content: context },
        { role: 'user' as const, content: suffix },
      ];
      expect(messages[0]?.content).toBe(context);
    }
  });

  it('compiles both declarative wire schemas through provider request validation', () => {
    expect(compileClientContract('mock', 'frontend-forge')?.name).toBe(
      'frontend-forge_findings_v1',
    );
    expect(compileClientContract('mock', 'api-shield')?.name).toBe('api-shield_findings_v1');
  });

  it.each(['state-management', 'lifecycle-defect', 'component-defect', 'framework-specific-fix'])(
    'accepts FrontendForge finding type %s in a valid round trip',
    (findingType) => {
      const parsed = clientContracts['frontend-forge'].parse([
        {
          ...base,
          agentId: 'frontend-forge',
          findingType,
          recommendation: 'Use a stable callback and cancel stale work.',
        },
      ]);
      expect(parsed).toHaveLength(1);
    },
  );

  it('preserves the supplied APIShield endpoint identifier after domain validation', () => {
    const endpoint = '  /v1/widgets/{widgetId}  ';
    const [parsed] = clientContracts['api-shield'].parse([
      {
        ...base,
        agentId: 'api-shield',
        findingType: 'contract-defect',
        endpoint,
      },
    ]);
    expect(parsed).toMatchObject({ endpoint });
  });

  it.each([
    'contract-defect',
    'response-inconsistency',
    'validation-failure',
    'api-design-improvement',
  ])('accepts APIShield finding type %s in a valid round trip', (findingType) => {
    const parsed = clientContracts['api-shield'].parse([
      {
        ...base,
        agentId: 'api-shield',
        findingType,
        endpoint: '/v1/widgets',
      },
    ]);
    expect(parsed).toHaveLength(1);
  });

  it('applies FrontendForge whole response maximum and rejects the off-by-one batch', () => {
    const findings = Array.from({ length: 101 }, (_, index) => ({
      ...base,
      id: `finding-${index}`,
      agentId: 'frontend-forge',
      findingType: 'component-defect',
      recommendation: 'Use a stable callback.',
    }));
    expect(() => clientContracts['frontend-forge'].parse(findings.slice(0, 100))).not.toThrow();
    expect(() => clientContracts['frontend-forge'].parse(findings)).toThrow();
  });

  it('rejects whitespace endpoints, missing recommendations, swapped shapes, verdicts and elevated evidence', () => {
    const api = {
      ...base,
      agentId: 'api-shield',
      findingType: 'contract-defect',
      endpoint: '   ',
    };
    expect(() => clientContracts['api-shield'].parse([api])).toThrow();
    expect(() =>
      clientContracts['frontend-forge'].parse([
        { ...base, agentId: 'frontend-forge', findingType: 'component-defect' },
      ]),
    ).toThrow();
    expect(() => clientContracts['frontend-forge'].parse([api])).toThrow();
    expect(() =>
      clientContracts['api-shield'].parse([
        {
          ...base,
          agentId: 'api-shield',
          findingType: 'contract-defect',
          endpoint: '/v1/widgets',
          verdict: 'approved',
        },
      ]),
    ).toThrow();
    expect(() =>
      clientContracts['api-shield'].parse([
        { ...api, endpoint: '/v1/widgets', evidenceLevel: 'runtime_verified' },
      ]),
    ).toThrow();
  });

  it('rejects unsupported runtime verification claims from both shapes', () => {
    expect(() =>
      clientContracts['frontend-forge'].parse([
        {
          ...base,
          agentId: 'frontend-forge',
          findingType: 'component-defect',
          recommendation: 'Use a stable callback.',
          evidenceLevel: 'runtime_verified',
        },
      ]),
    ).toThrow();
    expect(() =>
      clientContracts['api-shield'].parse([
        {
          ...base,
          agentId: 'api-shield',
          findingType: 'contract-defect',
          endpoint: '/v1/widgets',
          status: 'resolved',
        },
      ]),
    ).toThrow();
  });
});
