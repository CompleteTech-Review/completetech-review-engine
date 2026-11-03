import { describe, expect, it } from 'vitest';
import {
  EnterprisePolicyDecisionSchema,
  EnterprisePolicyRequestSchema,
  evaluateEnterprisePolicy,
  type EnterprisePolicyRequestInput,
} from '../src/index.js';

const request: EnterprisePolicyRequestInput = {
  action: 'review.publish',
  tenantId: 'tenant-1',
  repository: 'CompleteTech-Review/sandbox',
  risk: 'high',
  labels: ['security'],
  changedPaths: ['src/index.ts'],
  attributes: { security_approved: true },
};

describe('enterprise policy evaluation', () => {
  it('records a successful custom decision without changing a base allow', async () => {
    const decision = await evaluateEnterprisePolicy(
      { allowed: true, reasons: [] },
      request,
      async () => ({ allowed: true, reasons: [], ruleId: 'publish-approval' }),
    );

    expect(decision.allowed).toBe(true);
    expect(decision.reasons).toEqual([]);
    expect(decision.enterprise).toMatchObject({
      evaluated: true,
      allowed: true,
      reasons: [],
      ruleId: 'publish-approval',
      failedClosed: false,
    });
    expect(EnterprisePolicyDecisionSchema.parse(decision)).toEqual(decision);
  });

  it('cannot relax a base denial even when the enterprise rule allows', async () => {
    const decision = await evaluateEnterprisePolicy(
      { allowed: false, reasons: ['base policy denied'] },
      request,
      async () => ({ allowed: true, reasons: [] }),
    );

    expect(decision.allowed).toBe(false);
    expect(decision.reasons).toEqual(['base policy denied']);
    expect(decision.enterprise?.allowed).toBe(true);
  });

  it('tightens an allow with an enterprise denial and its reasons', async () => {
    const decision = await evaluateEnterprisePolicy(
      { allowed: true, reasons: [] },
      request,
      async () => ({ allowed: false, reasons: ['security review missing'], ruleId: 'security' }),
    );

    expect(decision.allowed).toBe(false);
    expect(decision.reasons).toEqual(['security review missing']);
    expect(decision.enterprise).toMatchObject({
      allowed: false,
      reasons: ['security review missing'],
      ruleId: 'security',
    });
  });

  it('deduplicates reasons and supplies a denial reason when the rule gives none', async () => {
    const decision = await evaluateEnterprisePolicy(
      { allowed: true, reasons: ['base note'] },
      request,
      async () => ({ allowed: false, reasons: ['base note'] }),
    );

    expect(decision.reasons).toEqual(['base note']);
    expect(decision.enterprise?.reasons).toEqual(['base note']);

    const emptyDenial = await evaluateEnterprisePolicy({ allowed: true }, request, async () => ({
      allowed: false,
      reasons: [],
    }));
    expect(emptyDenial.reasons).toEqual(['enterprise policy denied the request']);
    expect(emptyDenial.enterprise?.reasons).toEqual(['enterprise policy denied the request']);
  });

  it('fails closed when the evaluator throws or returns a malformed decision', async () => {
    const thrown = await evaluateEnterprisePolicy(
      { allowed: true, reasons: [] },
      request,
      async () => {
        throw new Error('OPA unavailable');
      },
    );
    expect(thrown).toMatchObject({
      allowed: false,
      reasons: ['enterprise policy evaluation failed'],
      enterprise: {
        allowed: false,
        failedClosed: true,
        reasons: ['enterprise policy evaluation failed'],
      },
    });

    const malformed = await evaluateEnterprisePolicy(
      { allowed: true, reasons: [] },
      request,
      async () => ({ allowed: 'yes', reasons: [] }),
    );
    expect(malformed.allowed).toBe(false);
    expect(malformed.enterprise?.failedClosed).toBe(true);
  });

  it('leaves the base decision untouched when no enterprise evaluator is configured', async () => {
    const decision = await evaluateEnterprisePolicy({ allowed: true, reasons: ['base'] }, request);
    expect(decision).toEqual({ allowed: true, reasons: ['base'], enterprise: null });
  });

  it('validates the request and rejects malformed metadata', () => {
    expect(() => EnterprisePolicyRequestSchema.parse({ ...request, action: '' })).toThrow();
    expect(() => EnterprisePolicyRequestSchema.parse({ ...request, risk: 'unknown' })).toThrow();
    expect(() => EnterprisePolicyRequestSchema.parse({ ...request, unknown: true })).toThrow();
  });
});
