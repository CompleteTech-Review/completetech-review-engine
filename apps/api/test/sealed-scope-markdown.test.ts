import { describe, expect, it, vi } from 'vitest';
import type { PlannerScopeReadInput, RetainedPlannerScope } from '@ctr/db';
import { downloadSealedScopeMarkdown } from '../src/sealed-scope-markdown.js';

const input: PlannerScopeReadInput = {
  tenantId: 'tenant',
  repositoryId: 'repository',
  sessionId: 'session',
  version: 2,
};
const approval = {
  ...input,
  approved: true as const,
  draftId: 'draft',
  contentHash: 'a'.repeat(64),
};
const retained: RetainedPlannerScope = {
  draftId: 'draft',
  sessionId: 'session',
  version: 2,
  contentHash: 'a'.repeat(64),
  scope: {
    interview_id: 'interview',
    summary: 'Résumé\n<script>alert(1)</script> [link](https://evil.test)',
    requirements: [
      { key: 'R2', description: 'second', source: 'source 2', status: 'proposed' },
      { key: 'R1', description: 'first', source: 'source 1', status: 'decided' },
    ],
    recommendations: [{ key: 'A', specialist_id: '専門家', body: 'Use *care*' }],
    verifier_checks: [{ key: 'V', verifier: 'Verifier', result: 'pass' }],
  },
};

describe('sealed scope Markdown download', () => {
  it('renders the approved scope in stable order and escapes untrusted content', async () => {
    const reader = vi.fn().mockResolvedValue(retained);
    const result = await downloadSealedScopeMarkdown(reader, input, approval);
    expect(reader).toHaveBeenCalledWith(input);
    expect(result?.filename).toBe('scope-v2.md');
    expect(result?.content).toContain(
      'Résumé&#10;&lt;script&gt;alert\\(1\\)&lt;/script&gt; \\[link\\]\\(https\\://evil\\.test\\)',
    );
    expect(result?.content).toContain('専門家');
    expect(result?.content).toContain('Use \\*care\\*');
    expect(result?.content).toContain('source 1');
    expect(result?.content).toContain('decided');
    expect(result?.content).toContain('Verifier');
    expect(result?.content.indexOf('R1')).toBeLessThan(result!.content.indexOf('R2'));
    expect(result?.content).toBe(
      (await downloadSealedScopeMarkdown(reader, input, approval))?.content,
    );
  });

  it('does not truncate large content', async () => {
    const summary = '界'.repeat(200_000);
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope: { ...retained.scope, summary } }),
      input,
      approval,
    );
    expect(result?.content).toContain(summary);
  });

  it('refuses missing seals and mismatched retained versions, identities and hashes', async () => {
    for (const value of [
      null,
      { ...retained, draftId: 'other' },
      { ...retained, version: 3 },
      { ...retained, sessionId: 'other' },
      { ...retained, contentHash: 'b'.repeat(64) },
    ]) {
      expect(await downloadSealedScopeMarkdown(async () => value, input, approval)).toBeNull();
    }
  });

  it('rejects absent or mismatched approval before reading', async () => {
    const reader = vi.fn().mockResolvedValue(retained);
    for (const binding of [
      null,
      { ...approval, approved: false },
      { ...approval, tenantId: 'other' },
      { ...approval, repositoryId: 'other' },
      { ...approval, sessionId: 'other' },
      { ...approval, version: 3 },
      { ...approval, draftId: '' },
      { ...approval, contentHash: 'invalid' },
    ]) {
      expect(
        await downloadSealedScopeMarkdown(reader, input, binding as typeof approval),
      ).toBeNull();
    }
    expect(reader).not.toHaveBeenCalled();
  });

  it('captures input and approval before an asynchronous read and propagates failures', async () => {
    const mutableInput = { ...input };
    const mutableApproval = { ...approval };
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reader = vi.fn(async () => {
      await wait;
      return retained;
    });
    const pending = downloadSealedScopeMarkdown(reader, mutableInput, mutableApproval);
    mutableInput.version = 3;
    mutableApproval.draftId = 'other';
    release();
    expect(await pending).not.toBeNull();
    expect(reader).toHaveBeenCalledWith(input);
    await expect(
      downloadSealedScopeMarkdown(
        async () => {
          throw new Error('offline');
        },
        input,
        approval,
      ),
    ).rejects.toThrow('offline');
  });
});
