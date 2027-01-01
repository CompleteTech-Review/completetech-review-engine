import { describe, expect, it } from 'vitest';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import { runDraftCorrectionReadback } from '../src/draft-correction-readback.js';
import {
  runDraftVerifierPass,
  type VerifierPassInput,
  type VerifierRequest,
} from '../src/draft-verifier-pass.js';
import { renderVerifiedDraftComment } from '../src/verified-draft-comment.js';

const input = (): VerifierPassInput => ({
  version: 'v1',
  digest: 'sha256:first',
  summary: 'A safe project summary',
  requirements: [
    { key: 'REQ-01', description: 'Search records', source: 'a1', status: 'decided' },
    { key: 'REQ-02', description: 'Filter records', source: 'a2', status: 'proposed' },
  ],
  answers: [
    { ref: 'a1', text: 'Search records' },
    { ref: 'a2', text: 'Filter records' },
  ],
  drafter: { vendor: 'anthropic', tier: 'deep' },
  verifier: { vendor: 'openai', tier: 'verifier' },
});

const register = (source = input()) =>
  assembleDraftRegister({
    summary: source.summary,
    statements: source.requirements.map((requirement) => ({
      id: requirement.key,
      statement: requirement.description,
      source: requirement.source,
      status: requirement.status === 'assumption' ? 'proposed' : requirement.status,
    })),
    assumptions: ['The catalog is available'],
    openQuestions: ['Which regions launch first?'],
  });

const supported = (request: VerifierRequest) => ({
  version: request.version,
  digest: request.digest,
  verdicts: request.requirements.map((requirement) => ({
    key: requirement.key,
    verdict: 'supported' as const,
  })),
});

async function verifiedPair() {
  const first = await runDraftVerifierPass(input(), (request) => ({
    version: request.version,
    digest: request.digest,
    verdicts: [
      { key: 'REQ-01', verdict: 'unsupported' },
      { key: 'REQ-02', verdict: 'supported' },
    ],
  }));
  const revised = {
    ...input(),
    version: 'v2',
    digest: 'sha256:second',
    requirements: first.revision.requirements,
  };
  const readback = await runDraftCorrectionReadback(first, revised, supported);
  return { verifierResult: readback.secondPass, readback, register: register(revised) };
}

describe('verified draft comment', () => {
  it('renders a corrected, bound register with moved-to-proposed keys', async () => {
    const values = await verifiedPair();
    const text = renderVerifiedDraftComment(values);
    expect(text).toContain('## Verified draft');
    expect(text).toContain('Version: v2');
    expect(text).toContain('Digest: sha256&#58;second');
    expect(text).toContain('Search records');
    expect(text).toContain('status: proposed');
    expect(text).toContain('Assumptions');
    expect(text).toContain('Open questions');
    expect(text).toContain('Verifier result: verified');
    expect(text).toContain('Moved to proposed: REQ&#45;01.');
  });

  it('matches requirements by key when the assembled register is reordered', async () => {
    const values = await verifiedPair();
    const reordered = {
      ...values.register,
      requirements: [...values.register.requirements].reverse(),
    };
    const text = renderVerifiedDraftComment({ ...values, register: reordered });
    expect(text.indexOf('REQ&#45;02')).toBeLessThan(text.indexOf('REQ&#45;01'));
  });

  it('escapes Markdown and breaks mentions in user supplied register text', async () => {
    const values = await verifiedPair();
    const hostile = {
      ...values.register,
      summary: '# heading [link](https://evil.test) @everyone',
      assumptions: ['**bold** <script> @team'],
      openQuestions: ['`code` and #123'],
    };
    const text = renderVerifiedDraftComment({ ...values, register: hostile });
    expect(text).not.toContain('# heading');
    expect(text).not.toContain('[link](');
    expect(text).not.toContain('@everyone');
    expect(text).not.toContain('@team');
    expect(text).toContain('&#35; heading');
  });

  it('refuses pending, stale, mismatched and incomplete registers', async () => {
    const values = await verifiedPair();
    expect(() =>
      renderVerifiedDraftComment({
        ...values,
        verifierResult: { ...values.verifierResult, status: 'pending' },
      }),
    ).toThrow();
    expect(() =>
      renderVerifiedDraftComment({
        ...values,
        readback: { ...values.readback, version: 'v1' },
      }),
    ).toThrow();
    expect(() =>
      renderVerifiedDraftComment({
        ...values,
        register: { ...values.register, requirements: values.register.requirements.slice(1) },
      }),
    ).toThrow();
    expect(() =>
      renderVerifiedDraftComment({
        ...values,
        register: {
          ...values.register,
          requirements: values.register.requirements.map((item, index) =>
            index === 0 ? { ...item, source: 'different' } : item,
          ),
        },
      }),
    ).toThrow();
  });
});
