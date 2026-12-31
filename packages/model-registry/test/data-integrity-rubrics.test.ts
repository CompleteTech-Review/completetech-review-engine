import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { checkProviderRequest } from '@ctr/core';
import { z } from 'zod';
import { DATA_INTEGRITY_CONTRACTS } from '../src/rubrics/data-integrity.js';

const headSha = 'a'.repeat(40);
const context = 'ctr-shared-pr-context-v1\n{"diff":"例"}';
const common = {
  id: 'finding-1',
  fingerprint: 'fingerprint-1',
  title: 'Review concern',
  body: 'The changed path can cause a concrete failure.',
  severity: 'medium' as const,
  evidenceLevel: 'model_inferred' as const,
  confidence: 0.8,
  file: 'db/change.sql',
  status: 'open' as const,
  headSha,
};

describe('DataGuard and DataSteward registry contracts', () => {
  it('binds each agent to the rubric reference in its specialist manifest', async () => {
    for (const [agentId, contract] of Object.entries(DATA_INTEGRITY_CONTRACTS)) {
      const document = JSON.parse(
        await readFile(
          new URL(`../../../schemas/specialists/agent-${agentId}.v1.json`, import.meta.url),
          'utf8',
        ),
      ) as { rubricRef: { key: string; version: string } };
      expect(contract.rubricRef).toEqual(document.rubricRef);
    }
  });

  it('keeps the Unicode context unchanged and appends only the core rubric message', () => {
    const guard = DATA_INTEGRITY_CONTRACTS['data-guard'].suffix(context);
    const steward = DATA_INTEGRITY_CONTRACTS['data-steward'].suffix(context);
    expect(guard).toHaveLength(1);
    expect(steward).toHaveLength(1);
    expect(guard[0]?.content).toContain('rollback');
    expect(steward[0]?.content).toContain('incomplete-deletion');

    const messages = [
      { role: 'system' as const, content: 'Shared instruction' },
      { role: 'user' as const, content: context },
      ...guard,
    ];
    expect(messages[1]?.content).toBe(context);
    expect(messages[1]?.content).toContain('例');
    expect(messages.filter((message) => message.content === context)).toHaveLength(1);
  });

  it('compiles both extra wire shapes and parses valid extended rows', () => {
    const guard = DATA_INTEGRITY_CONTRACTS['data-guard'];
    const steward = DATA_INTEGRITY_CONTRACTS['data-steward'];
    for (const [agentId, contract] of [
      ['data-guard', guard],
      ['data-steward', steward],
    ] as const) {
      const wire = z.object({
        findings: z.array(
          z.object({
            id: z.string(),
            fingerprint: z.string(),
            agentId: z.string(),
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
            status: z.enum(['open', 'resolved', 'dismissed', 'superseded', 'regressed']),
            headSha: z.string(),
            ...contract.fields.shape,
          }),
        ),
      });
      expect(() =>
        checkProviderRequest(
          'mock',
          { streaming: true, structuredOutput: true },
          {
            model: 'mock',
            messages: [{ role: 'user', content: 'review' }],
            structuredOutput: { name: `${agentId}-findings`, schema: wire },
          },
          'invoke',
        ),
      ).not.toThrow();
    }

    expect(
      guard.parse([
        {
          ...common,
          agentId: 'data-guard',
          findingType: 'rollback-concern',
          recommendation: 'Preserve a reversible recovery path.',
        },
      ]),
    ).toHaveLength(1);
    expect(
      steward.parse([
        {
          ...common,
          agentId: 'data-steward',
          findingType: 'incomplete-deletion',
          dataEvidence: 'The downstream store is not covered.',
        },
      ]),
    ).toHaveLength(1);
  });

  it('accepts every other supported finding type under the corresponding agent', () => {
    for (const findingType of ['unsafe-migration', 'missing-constraint', 'query-defect']) {
      expect(
        DATA_INTEGRITY_CONTRACTS['data-guard'].parse([
          {
            ...common,
            agentId: 'data-guard',
            findingType,
            recommendation: 'Use the existing invariant and verify the migration order.',
          },
        ]),
      ).toHaveLength(1);
    }
    for (const findingType of ['data-quality-defect', 'retention-gap']) {
      expect(
        DATA_INTEGRITY_CONTRACTS['data-steward'].parse([
          {
            ...common,
            agentId: 'data-steward',
            findingType,
            dataEvidence: 'The supplied data contract identifies the affected flow.',
          },
        ]),
      ).toHaveLength(1);
    }
  });

  it('rejects swapped extension names, claimed reproduction and free-text decisions', () => {
    const guard = DATA_INTEGRITY_CONTRACTS['data-guard'];
    const steward = DATA_INTEGRITY_CONTRACTS['data-steward'];
    expect(() =>
      guard.parse([
        {
          ...common,
          agentId: 'data-guard',
          findingType: 'rollback-concern',
          dataEvidence: 'Wrong extension name.',
        },
      ]),
    ).toThrow();
    expect(() =>
      steward.parse([
        {
          ...common,
          agentId: 'data-steward',
          findingType: 'incomplete-deletion',
          recommendation: 'Wrong extension name.',
        },
      ]),
    ).toThrow();

    for (const contract of [guard, steward]) {
      const agentId = contract === guard ? 'data-guard' : 'data-steward';
      const extension =
        agentId === 'data-guard'
          ? { findingType: 'rollback-concern', recommendation: 'Restore safely.' }
          : { findingType: 'incomplete-deletion', dataEvidence: 'A copy remains.' };
      for (const extra of [
        { evidenceLevel: 'test_reproduced' },
        { evidenceLevel: 'static_tool' },
        { evidenceLevel: 'runtime_verified' },
        { verdict: 'approve' },
        { decision: 'blocking' },
      ]) {
        expect(() => contract.parse([{ ...common, ...extension, agentId, ...extra }])).toThrow();
      }
    }
  });
});
