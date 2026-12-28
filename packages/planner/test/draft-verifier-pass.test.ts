import { describe, expect, it, vi } from 'vitest';
import { runDraftVerifierPass, type VerifierRequest } from '../src/draft-verifier-pass.js';

const input = () => ({
  version: 'v1',
  digest: 'sha256:abc',
  summary: 'Draft summary',
  requirements: [
    { key: 'R1', description: 'First', source: 'a1', status: 'decided' as const },
    { key: 'R2', description: 'Second', source: 'a2', status: 'decided' as const },
  ],
  answers: [
    { ref: 'a1', text: 'Answer one' },
    { ref: 'a2', text: 'Answer two' },
  ],
  drafter: { vendor: 'anthropic', tier: 'deep' },
  verifier: { vendor: 'openai', tier: 'verifier' },
});
const supported = (request: VerifierRequest) => ({
  version: request.version,
  digest: request.digest,
  verdicts: [
    { key: 'R1', verdict: 'supported' as const },
    { key: 'R2', verdict: 'supported' as const },
  ],
});

describe('offline draft verifier pass', () => {
  it('validates and freezes declared fields from getters without forwarding extras', async () => {
    const status = vi.fn(() => 'decided' as const);
    const text = vi.fn(() => 'Answer one');
    class Requirement {
      key = 'R1';
      description = 'First';
      source = 'a1';
      extra = 'private';
      get status() {
        return status();
      }
    }
    class Answer {
      ref = 'a1';
      extra = 'private';
      get text() {
        return text();
      }
    }
    const result = await runDraftVerifierPass(
      { ...input(), requirements: [new Requirement()], answers: [new Answer()] },
      (request) => {
        expect(request.requirements).toEqual([
          { key: 'R1', description: 'First', source: 'a1', status: 'decided' },
        ]);
        expect(request.answers).toEqual([{ ref: 'a1', text: 'Answer one' }]);
        expect(Object.isFrozen(request.requirements[0])).toBe(true);
        expect(Object.isFrozen(request.answers[0])).toBe(true);
        return {
          version: request.version,
          digest: request.digest,
          verdicts: [{ key: 'R1', verdict: 'unsupported' }],
        };
      },
    );
    expect(status).toHaveBeenCalledOnce();
    expect(text).toHaveBeenCalledOnce();
    expect(result.revision.requirements[0]?.status).toBe('proposed');
    expect(result.revision.movedKeys).toEqual(['R1']);
    expect(result.status).toBe('pending');
  });

  it('passes the complete snapshot to the callback and returns a bound verified summary', async () => {
    const data = input();
    const callback = vi.fn(async (request: VerifierRequest) => supported(request));
    const result = await runDraftVerifierPass(data, callback);
    expect(callback).toHaveBeenCalledOnce();
    expect(callback.mock.calls[0]![0]).toMatchObject({
      version: data.version,
      digest: data.digest,
      summary: data.summary,
      requirements: data.requirements,
      answers: data.answers,
    });
    expect(result).toMatchObject({
      version: 'v1',
      digest: 'sha256:abc',
      revision: { publishable: true },
      status: 'verified',
    });
    expect(result.comment).toContain('Verified');
    expect(data).toEqual(input());
  });

  it('refuses same or noncanonical vendors and a non-verifier tier before invocation', async () => {
    for (const verifier of [
      { vendor: 'anthropic', tier: 'verifier' },
      { vendor: ' OpenAI ', tier: 'verifier' },
      { vendor: '', tier: 'verifier' },
      { vendor: 'openai', tier: 'deep' },
    ]) {
      const callback = vi.fn(supported);
      await expect(runDraftVerifierPass({ ...input(), verifier }, callback)).rejects.toThrow();
      expect(callback).not.toHaveBeenCalled();
    }
  });

  it('rejects incomplete, duplicate, foreign, and stale responses', async () => {
    for (const response of [
      {
        version: 'v1',
        digest: 'sha256:abc',
        verdicts: [{ key: 'R1', verdict: 'supported' as const }],
      },
      {
        version: 'v1',
        digest: 'sha256:abc',
        verdicts: [
          { key: 'R1', verdict: 'supported' as const },
          { key: 'R1', verdict: 'supported' as const },
        ],
      },
      {
        version: 'v1',
        digest: 'sha256:abc',
        verdicts: [
          { key: 'R1', verdict: 'supported' as const },
          { key: 'R3', verdict: 'supported' as const },
        ],
      },
      { ...supported({ ...input() }), version: 'v2' },
      { ...supported({ ...input() }), digest: 'other' },
    ])
      await expect(runDraftVerifierPass(input(), () => response)).rejects.toThrow();
  });

  it('applies contradictions and unsupported statements as pending corrections', async () => {
    const result = await runDraftVerifierPass(input(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        {
          key: 'R1',
          verdict: 'contradiction',
          correction: { description: 'Corrected', answerRef: 'a2' },
        },
        { key: 'R2', verdict: 'unsupported' },
      ],
    }));
    expect(result.revision.requirements).toMatchObject([
      { description: 'Corrected', source: 'a2' },
      { status: 'proposed' },
    ]);
    expect(result.revision.publishable).toBe(false);
    expect(result.status).toBe('pending');
    expect(result.comment).toContain('Pending');
    expect(result.comment).not.toContain('Verified');
  });

  it('keeps an ungrounded contradiction unresolved', async () => {
    const result = await runDraftVerifierPass(input(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        {
          key: 'R1',
          verdict: 'contradiction',
          correction: { description: 'x', answerRef: 'missing' },
        },
        { key: 'R2', verdict: 'supported' },
      ],
    }));
    expect(result.revision.unresolvedKeys).toEqual(['R1']);
    expect(result.status).toBe('pending');
  });

  it('propagates callback failure and refuses invalid answer sets before invocation', async () => {
    await expect(
      runDraftVerifierPass(input(), () => {
        throw new Error('offline');
      }),
    ).rejects.toThrow('offline');
    const callback = vi.fn(supported);
    await expect(
      runDraftVerifierPass(
        {
          ...input(),
          answers: [
            { ref: 'a1', text: 'one' },
            { ref: 'a1', text: 'two' },
          ],
        },
        callback,
      ),
    ).rejects.toThrow();
    expect(callback).not.toHaveBeenCalled();
  });

  it('does not put untrusted content in the comment or allow callback mutation to change the revision', async () => {
    const data = input();
    data.requirements[0]!.description = '@everyone <script>bad</script>';
    const result = await runDraftVerifierPass(data, (request) => {
      try {
        (request.requirements[0] as { description: string }).description = 'tampered';
      } catch {
        /* frozen */
      }
      return supported(request);
    });
    expect(result.revision.requirements[0]!.description).toBe('@everyone <script>bad</script>');
    expect(result.comment).not.toContain('@everyone');
  });
});
