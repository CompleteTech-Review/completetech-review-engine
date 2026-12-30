import { describe, expect, it, vi } from 'vitest';
import { runDraftCorrectionReadback } from '../src/draft-correction-readback.js';
import {
  runDraftVerifierPass,
  type VerifierPassInput,
  type VerifierRequest,
  type VerifierResponse,
} from '../src/draft-verifier-pass.js';

const baseInput = (): VerifierPassInput => ({
  version: 'v1',
  digest: 'sha256:first',
  summary: 'Initial draft summary',
  requirements: [
    { key: 'R1', description: 'First requirement', source: 'a1', status: 'decided' },
    { key: 'R2', description: 'Second requirement', source: 'a2', status: 'decided' },
  ],
  answers: [
    { ref: 'a1', text: 'Answer one' },
    { ref: 'a2', text: 'Answer two' },
  ],
  drafter: { vendor: 'anthropic', tier: 'deep' },
  verifier: { vendor: 'openai', tier: 'verifier' },
});

const allSupported = (request: VerifierRequest): VerifierResponse => ({
  version: request.version,
  digest: request.digest,
  verdicts: request.requirements.map((req) => ({ key: req.key, verdict: 'supported' as const })),
});

const revisedInputFrom = (
  firstPass: Awaited<ReturnType<typeof runDraftVerifierPass>>,
  overrides?: Partial<VerifierPassInput>,
): VerifierPassInput => ({
  ...baseInput(),
  version: 'v2',
  digest: 'sha256:second',
  summary: 'Revised draft summary',
  requirements: firstPass.revision.requirements,
  ...overrides,
});

describe('draft correction readback', () => {
  it('preserves moved requirement keys when an unsupported decided statement passes on rerun', async () => {
    const firstPass = await runDraftVerifierPass(baseInput(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        { key: 'R1', verdict: 'supported' },
        { key: 'R2', verdict: 'unsupported' },
      ],
    }));
    expect(firstPass.status).toBe('pending');
    expect(firstPass.revision.movedKeys).toEqual(['R2']);

    const verify = vi.fn(allSupported);
    const readback = await runDraftCorrectionReadback(
      firstPass,
      revisedInputFrom(firstPass),
      verify,
    );

    expect(verify).toHaveBeenCalledOnce();
    expect(readback.firstVersion).toBe('v1');
    expect(readback.firstDigest).toBe('sha256:first');
    expect(readback.version).toBe('v2');
    expect(readback.digest).toBe('sha256:second');
    expect(readback.status).toBe('verified');
    expect(readback.movedKeys).toEqual(['R2']);
    expect(readback.unresolvedKeys).toEqual([]);
    expect(readback.furtherRevisionRequired).toBe(false);
    expect(readback.comment).toBe(
      [
        'Draft correction readback: verified.',
        'Moved to proposed: R2.',
        'Unresolved contradictions: none.',
        'Further revision required: no.',
      ].join('\n'),
    );
  });

  it('verifies a corrected contradiction whose source refers to a supplied answer', async () => {
    const firstPass = await runDraftVerifierPass(baseInput(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        {
          key: 'R1',
          verdict: 'contradiction',
          correction: { description: 'Corrected first requirement', answerRef: 'a2' },
        },
        { key: 'R2', verdict: 'supported' },
      ],
    }));
    const readback = await runDraftCorrectionReadback(
      firstPass,
      revisedInputFrom(firstPass),
      allSupported,
    );
    expect(readback.status).toBe('verified');
    expect(readback.movedKeys).toEqual([]);
    expect(readback.unresolvedKeys).toEqual([]);
    expect(readback.furtherRevisionRequired).toBe(false);
  });

  it('rejects a corrected source absent from the supplied answers before calling the verifier', async () => {
    const firstPass = await runDraftVerifierPass(baseInput(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        {
          key: 'R1',
          verdict: 'contradiction',
          correction: { description: 'Corrected first requirement', answerRef: 'a2' },
        },
        { key: 'R2', verdict: 'supported' },
      ],
    }));
    const verify = vi.fn(allSupported);
    await expect(
      runDraftCorrectionReadback(
        firstPass,
        revisedInputFrom(firstPass, {
          answers: [{ ref: 'a1', text: 'Only answer one' }],
        }),
        verify,
      ),
    ).rejects.toThrow('revised draft answers do not match first pass');
    expect(verify).not.toHaveBeenCalled();
  });

  it('requires the full answer set and exact text while allowing reordered answers', async () => {
    const firstInput = baseInput();
    const firstPass = await runDraftVerifierPass(firstInput, allSupported);

    const invalidAnswers: Array<readonly [VerifierPassInput['answers'], string]> = [
      [[{ ref: 'a1', text: 'Answer one' }], 'revised draft answers do not match first pass'],
      [
        [...firstInput.answers, { ref: 'a3', text: 'Added answer' }],
        'revised draft answers do not match first pass',
      ],
      [[firstInput.answers[0]!, firstInput.answers[0]!], 'duplicate answer ref'],
      [
        [firstInput.answers[0]!, { ref: 'a2', text: 'Edited answer two' }],
        'revised draft answers do not match first pass',
      ],
    ];
    for (const [answers, error] of invalidAnswers) {
      const verify = vi.fn(allSupported);
      await expect(
        runDraftCorrectionReadback(firstPass, revisedInputFrom(firstPass, { answers }), verify),
      ).rejects.toThrow(error);
      expect(verify).not.toHaveBeenCalled();
    }

    const verify = vi.fn(allSupported);
    const readback = await runDraftCorrectionReadback(
      firstPass,
      revisedInputFrom(firstPass, { answers: [...firstInput.answers].reverse() }),
      verify,
    );
    expect(verify).toHaveBeenCalledOnce();
    expect(readback.status).toBe('verified');
  });

  it('keeps the owned first-pass answer snapshot when the callback mutates caller input', async () => {
    const firstInput = baseInput();
    const firstPass = await runDraftVerifierPass(firstInput, (request) => {
      (firstInput.answers[0] as { ref: string; text: string }).text = 'Changed during callback';
      return allSupported(request);
    });
    const verify = vi.fn(allSupported);
    const readback = await runDraftCorrectionReadback(
      firstPass,
      revisedInputFrom(firstPass),
      verify,
    );
    expect(verify).toHaveBeenCalledOnce();
    expect(readback.status).toBe('verified');
  });

  it('rejects mismatched revised requirements before calling the verifier', async () => {
    const firstPass = await runDraftVerifierPass(baseInput(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        {
          key: 'R1',
          verdict: 'contradiction',
          correction: { description: 'Corrected first requirement', answerRef: 'a2' },
        },
        { key: 'R2', verdict: 'unsupported' },
      ],
    }));
    const mismatches = [
      baseInput().requirements,
      [
        { ...firstPass.revision.requirements[0]!, description: 'Different text' },
        firstPass.revision.requirements[1]!,
      ],
      [firstPass.revision.requirements[0]!],
      [
        ...firstPass.revision.requirements,
        { key: 'R3', description: 'Extra', source: 'a1', status: 'proposed' as const },
      ],
    ];
    for (const requirements of mismatches) {
      const verify = vi.fn(allSupported);
      await expect(
        runDraftCorrectionReadback(
          firstPass,
          revisedInputFrom(firstPass, { requirements }),
          verify,
        ),
      ).rejects.toThrow('revised draft requirements do not match first revision');
      expect(verify).not.toHaveBeenCalled();
    }
  });

  it('rejects reuse of the first version or digest before calling the verifier', async () => {
    const firstPass = await runDraftVerifierPass(baseInput(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        { key: 'R1', verdict: 'supported' },
        { key: 'R2', verdict: 'unsupported' },
      ],
    }));
    for (const binding of [
      { version: 'v1', digest: 'sha256:first' },
      { version: 'v1', digest: 'sha256:second' },
      { version: 'v2', digest: 'sha256:first' },
    ]) {
      const verify = vi.fn(allSupported);
      await expect(
        runDraftCorrectionReadback(firstPass, revisedInputFrom(firstPass, binding), verify),
      ).rejects.toThrow('revised draft must not reuse first pass binding');
      expect(verify).not.toHaveBeenCalled();
    }
  });

  it('rejects a stale verifier reply bound to the first draft', async () => {
    const firstPass = await runDraftVerifierPass(baseInput(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        { key: 'R1', verdict: 'supported' },
        { key: 'R2', verdict: 'unsupported' },
      ],
    }));
    await expect(
      runDraftCorrectionReadback(firstPass, revisedInputFrom(firstPass), (request) => ({
        version: 'v1',
        digest: 'sha256:first',
        verdicts: request.requirements.map((req) => ({
          key: req.key,
          verdict: 'supported' as const,
        })),
      })),
    ).rejects.toThrow('invalid or stale verifier response');
  });

  it('keeps unresolved contradictions and further revisions visibly pending', async () => {
    const firstPass = await runDraftVerifierPass(baseInput(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        { key: 'R1', verdict: 'contradiction' },
        { key: 'R2', verdict: 'unsupported' },
      ],
    }));
    const readback = await runDraftCorrectionReadback(
      firstPass,
      revisedInputFrom(firstPass),
      allSupported,
    );
    expect(readback.status).toBe('pending');
    expect(readback.movedKeys).toEqual(['R2']);
    expect(readback.unresolvedKeys).toEqual(['R1']);
    expect(readback.furtherRevisionRequired).toBe(false);
    expect(readback.comment).toContain('pending');
    expect(readback.comment).toContain('Unresolved contradictions: R1.');

    const movedAgainPass = await runDraftVerifierPass(baseInput(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        { key: 'R1', verdict: 'supported' },
        { key: 'R2', verdict: 'unsupported' },
      ],
    }));
    const secondPending = await runDraftCorrectionReadback(
      movedAgainPass,
      revisedInputFrom(movedAgainPass),
      (request) => ({
        version: request.version,
        digest: request.digest,
        verdicts: [
          { key: 'R1', verdict: 'unsupported' },
          { key: 'R2', verdict: 'supported' },
        ],
      }),
    );
    expect(secondPending.status).toBe('pending');
    expect(secondPending.movedKeys).toEqual(['R1', 'R2']);
    expect(secondPending.furtherRevisionRequired).toBe(true);
    expect(secondPending.comment).toContain('Moved to proposed: R1, R2.');
    expect(secondPending.comment).toContain('Further revision required: yes.');
  });

  it('renders only safe requirement references and fixed text', async () => {
    const unsafeKey = '@everyone <script>alert(1)</script>';
    const firstPass = await runDraftVerifierPass(
      {
        ...baseInput(),
        requirements: [
          { key: unsafeKey, description: 'Bad @channel text', source: 'a1', status: 'decided' },
        ],
        answers: [{ ref: 'a1', text: '<b>untrusted answer</b>' }],
      },
      (request) => ({
        version: request.version,
        digest: request.digest,
        verdicts: [{ key: unsafeKey, verdict: 'unsupported' }],
      }),
    );
    const readback = await runDraftCorrectionReadback(
      firstPass,
      revisedInputFrom(firstPass, {
        answers: [{ ref: 'a1', text: '<b>untrusted answer</b>' }],
      }),
      allSupported,
    );
    expect(readback.comment).not.toContain('@everyone');
    expect(readback.comment).not.toContain('<script>');
    expect(readback.comment).not.toContain('@channel');
    expect(readback.comment).not.toContain('<b>');
    expect(readback.comment).toContain('1 reference omitted');
  });

  it('reads getter-backed revised requirements and answers only once', async () => {
    const firstPass = await runDraftVerifierPass(baseInput(), (request) => ({
      version: request.version,
      digest: request.digest,
      verdicts: [
        { key: 'R1', verdict: 'supported' },
        { key: 'R2', verdict: 'unsupported' },
      ],
    }));
    const statusGetter = vi.fn(() => 'proposed' as const);
    const textGetter = vi.fn(() => 'Answer two');
    const req2 = {
      key: 'R2',
      description: 'Second requirement',
      source: 'a2',
      get status() {
        return statusGetter();
      },
    };
    const answer2 = {
      ref: 'a2',
      get text() {
        return textGetter();
      },
    };
    const readback = await runDraftCorrectionReadback(
      firstPass,
      revisedInputFrom(firstPass, {
        requirements: [firstPass.revision.requirements[0]!, req2],
        answers: [{ ref: 'a1', text: 'Answer one' }, answer2],
      }),
      allSupported,
    );
    expect(statusGetter).toHaveBeenCalledOnce();
    expect(textGetter).toHaveBeenCalledOnce();
    expect(readback.status).toBe('verified');
  });
});
