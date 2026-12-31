import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { runMockReview, type MockReviewResult } from '@ctr/review';
import {
  previewAdmittedSuggestions,
  type AdmittedSuggestionPreviewRequest,
} from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const repositoryId = '33333333-3333-3333-3333-333333333333';
const installationId = '44444444-4444-4444-4444-444444444444';
const baseSha = 'b'.repeat(40);
const repository = 'acme/repo';
const pullRequestNumber = 17;
const filePath = 'src/pricing.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const blobSha = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');

type RunFixture = Readonly<{
  label: 'alpha' | 'beta';
  runId: string;
  snapshotId: string;
  headSha: string;
  lines: readonly string[];
  reviewedLine: number;
  expected: string;
  replacement: string;
  findingId: string;
  title: string;
  body: string;
}>;

const alphaFixture: RunFixture = {
  label: 'alpha',
  runId: '22222222-2222-2222-2222-222222222221',
  snapshotId: '55555555-5555-5555-5555-555555555551',
  headSha: 'a'.repeat(40),
  lines: [
    "const currency = 'USD';",
    'const alphaRate = 10;',
    'const active = true;',
    'const alphaLimit = 200;',
  ],
  reviewedLine: 2,
  expected: 'const alphaRate = 10;',
  replacement: 'const alphaRate = 15;',
  findingId: 'alpha-rate-finding',
  title: 'Adjust alpha rate',
  body: 'Raise the alpha rate floor to match the policy.',
};

const betaFixture: RunFixture = {
  label: 'beta',
  runId: '22222222-2222-2222-2222-222222222222',
  snapshotId: '55555555-5555-5555-5555-555555555552',
  headSha: 'c'.repeat(40),
  lines: [
    "const currency = 'USD';",
    'const betaRate = 20;',
    'const active = true;',
    'const betaLimit = 400;',
  ],
  reviewedLine: 4,
  expected: 'const betaLimit = 400;',
  replacement: 'const betaLimit = 600;',
  findingId: 'beta-limit-finding',
  title: 'Adjust beta limit',
  body: 'Raise the beta limit ceiling to match the policy.',
};

function fileContent(fixture: RunFixture): string {
  return `${fixture.lines.join('\n')}\n`;
}

function requestFor(fixture: RunFixture): AdmittedSuggestionPreviewRequest {
  return {
    tenantId,
    runId: fixture.runId,
    expectedRepository: repository,
    expectedPullRequestNumber: pullRequestNumber,
    expectedHeadSha: fixture.headSha,
  };
}

function expectedKey(fixture: RunFixture) {
  return {
    tenantId,
    runId: fixture.runId,
    expectedHeadSha: fixture.headSha,
  };
}

function admittedFor(fixture: RunFixture): AdmittedCaptureRead {
  const content = fileContent(fixture);
  const diff = [
    `diff --git a/${filePath} b/${filePath}`,
    '--- /dev/null',
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${fixture.lines.length} @@`,
    ...fixture.lines.map((line) => `+${line}`),
    '',
  ].join('\n');
  const binding = {
    tenantId,
    runId: fixture.runId,
    snapshotId: fixture.snapshotId,
    repositoryId,
    pullNumber: pullRequestNumber,
    headSha: fixture.headSha,
    app: 'review' as const,
    installationId,
    githubAppId: 2,
    githubInstallationId: 3,
    githubRepositoryId: 4,
    owner: 'acme',
    repo: 'repo',
  };
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 3,
    repositoryId: 4,
    owner: 'acme',
    repo: 'repo',
    pullNumber: pullRequestNumber,
    headSha: fixture.headSha,
    baseSha,
    mergeBaseSha: baseSha,
    files: [
      {
        filename: filePath,
        status: 'added',
        sha: blobSha(content),
        additions: fixture.lines.length,
        deletions: 0,
        changes: fixture.lines.length,
        content,
      },
    ],
    diff,
  });
  return {
    binding,
    capture: {
      tenantId,
      runId: fixture.runId,
      snapshotId: fixture.snapshotId,
      repositoryId,
      pullNumber: pullRequestNumber,
      headSha: fixture.headSha,
      app: 'review',
      installationId,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}

type Deferred<T> = Readonly<{
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}>;

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type RecordedRead = Readonly<{
  key: { tenantId: string; runId: string; expectedHeadSha: string };
  signal: AbortSignal | undefined;
  gate: Deferred<AdmittedCaptureRead>;
}>;

function createDeferredReader() {
  const calls: RecordedRead[] = [];
  const read = vi.fn(
    (
      key: { tenantId: string; runId: string; expectedHeadSha: string },
      signal?: AbortSignal,
    ): Promise<AdmittedCaptureRead> => {
      const gate = deferred<AdmittedCaptureRead>();
      calls.push({ key: { ...key }, signal, gate });
      return gate.promise;
    },
  );
  const close = vi.fn(async () => {});
  const reader = { read, close } as unknown as AdmittedCaptureReader;
  const callsFor = (fixture: RunFixture) =>
    calls.filter((call) => call.key.runId === fixture.runId);
  return { reader, read, close, calls, callsFor };
}

function assertPayload(
  payload: Awaited<ReturnType<typeof previewAdmittedSuggestions>>,
  fixture: RunFixture,
  sibling: RunFixture,
) {
  expect(payload.review.commit_id).toBe(fixture.headSha);
  expect(payload.review.comments).toHaveLength(1);
  expect(payload.review.comments[0]).toMatchObject({
    path: filePath,
    line: fixture.reviewedLine,
    side: 'RIGHT',
  });
  expect(payload.review.comments[0]?.body).toContain(fixture.title);
  expect(payload.review.comments[0]?.body).toContain(
    `\`\`\`suggestion\n${fixture.replacement}\n\`\`\``,
  );
  expect(payload.writes).toEqual([]);

  const serialized = JSON.stringify(payload);
  for (const token of [
    sibling.runId,
    sibling.headSha,
    sibling.expected,
    sibling.replacement,
    sibling.findingId,
    sibling.title,
  ]) {
    expect(serialized).not.toContain(token);
  }
}

async function buildReview(fixture: RunFixture): Promise<MockReviewResult> {
  const initial = await runMockReview({
    tenantId,
    repository,
    pullRequestNumber,
    headSha: fixture.headSha,
    files: [{ path: filePath, content: fileContent(fixture) }],
  });
  return {
    ...initial,
    runId: fixture.runId,
    findings: [
      {
        id: fixture.findingId,
        fingerprint: fixture.findingId,
        agentId: 'mock-reviewer',
        title: fixture.title,
        body: fixture.body,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        status: 'open',
        file: filePath,
        line: fixture.reviewedLine,
        headSha: fixture.headSha,
      },
    ],
  };
}

let alphaReview: MockReviewResult;
let betaReview: MockReviewResult;

beforeAll(async () => {
  alphaReview = await buildReview(alphaFixture);
  betaReview = await buildReview(betaFixture);
});

describe('admitted preview parallel reads', () => {
  it('isolates concurrent runs for the same pull request when second reads finish in reverse order', async () => {
    const fixtureReader = createDeferredReader();

    const alphaPending = previewAdmittedSuggestions(
      fixtureReader.reader,
      requestFor(alphaFixture),
      alphaReview,
      [{ findingIndex: 0, expected: alphaFixture.expected, replacement: alphaFixture.replacement }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );
    const betaPending = previewAdmittedSuggestions(
      fixtureReader.reader,
      requestFor(betaFixture),
      betaReview,
      [{ findingIndex: 0, expected: betaFixture.expected, replacement: betaFixture.replacement }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    await vi.waitFor(() => {
      expect(fixtureReader.callsFor(alphaFixture)).toHaveLength(1);
      expect(fixtureReader.callsFor(betaFixture)).toHaveLength(1);
    });

    fixtureReader.callsFor(alphaFixture)[0]!.gate.resolve(admittedFor(alphaFixture));
    fixtureReader.callsFor(betaFixture)[0]!.gate.resolve(admittedFor(betaFixture));

    await vi.waitFor(() => {
      expect(fixtureReader.callsFor(alphaFixture)).toHaveLength(2);
      expect(fixtureReader.callsFor(betaFixture)).toHaveLength(2);
    });

    expect(fixtureReader.callsFor(alphaFixture).map((call) => call.key)).toEqual([
      expectedKey(alphaFixture),
      expectedKey(alphaFixture),
    ]);
    expect(fixtureReader.callsFor(betaFixture).map((call) => call.key)).toEqual([
      expectedKey(betaFixture),
      expectedKey(betaFixture),
    ]);

    let alphaSettled = false;
    void alphaPending.finally(() => {
      alphaSettled = true;
    });

    // Finish beta's second read before alpha's second read.
    fixtureReader.callsFor(betaFixture)[1]!.gate.resolve(admittedFor(betaFixture));
    const betaPayload = await betaPending;
    expect(alphaSettled).toBe(false);
    assertPayload(betaPayload, betaFixture, alphaFixture);

    fixtureReader.callsFor(alphaFixture)[1]!.gate.resolve(admittedFor(alphaFixture));
    const alphaPayload = await alphaPending;
    assertPayload(alphaPayload, alphaFixture, betaFixture);

    expect(fixtureReader.read).toHaveBeenCalledTimes(4);
    expect(fixtureReader.close).not.toHaveBeenCalled();
  });

  it('fails only the run whose authorization is revoked on reread', async () => {
    const fixtureReader = createDeferredReader();

    const alphaPending = previewAdmittedSuggestions(
      fixtureReader.reader,
      requestFor(alphaFixture),
      alphaReview,
      [{ findingIndex: 0, expected: alphaFixture.expected, replacement: alphaFixture.replacement }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );
    const betaPending = previewAdmittedSuggestions(
      fixtureReader.reader,
      requestFor(betaFixture),
      betaReview,
      [{ findingIndex: 0, expected: betaFixture.expected, replacement: betaFixture.replacement }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    await vi.waitFor(() => {
      expect(fixtureReader.callsFor(alphaFixture)).toHaveLength(1);
      expect(fixtureReader.callsFor(betaFixture)).toHaveLength(1);
    });

    fixtureReader.callsFor(alphaFixture)[0]!.gate.resolve(admittedFor(alphaFixture));
    fixtureReader.callsFor(betaFixture)[0]!.gate.resolve(admittedFor(betaFixture));

    await vi.waitFor(() => {
      expect(fixtureReader.callsFor(alphaFixture)).toHaveLength(2);
      expect(fixtureReader.callsFor(betaFixture)).toHaveLength(2);
    });

    // Revoke alpha on reread while beta's second read is still pending.
    fixtureReader.callsFor(alphaFixture)[1]!.gate.reject(new Error('authorization revoked'));
    await expect(alphaPending).rejects.toThrow('authorization revoked');

    fixtureReader.callsFor(betaFixture)[1]!.gate.resolve(admittedFor(betaFixture));
    const betaPayload = await betaPending;
    assertPayload(betaPayload, betaFixture, alphaFixture);

    expect(fixtureReader.callsFor(alphaFixture).map((call) => call.key)).toEqual([
      expectedKey(alphaFixture),
      expectedKey(alphaFixture),
    ]);
    expect(fixtureReader.callsFor(betaFixture).map((call) => call.key)).toEqual([
      expectedKey(betaFixture),
      expectedKey(betaFixture),
    ]);
    expect(fixtureReader.read).toHaveBeenCalledTimes(4);
    expect(fixtureReader.close).not.toHaveBeenCalled();
  });

  it('fails only the request cancelled between reads', async () => {
    const fixtureReader = createDeferredReader();
    const alphaController = new AbortController();
    const betaController = new AbortController();

    const alphaPending = previewAdmittedSuggestions(
      fixtureReader.reader,
      requestFor(alphaFixture),
      alphaReview,
      [{ findingIndex: 0, expected: alphaFixture.expected, replacement: alphaFixture.replacement }],
      [{ findingIndex: 0, side: 'RIGHT' }],
      alphaController.signal,
    );
    const betaPending = previewAdmittedSuggestions(
      fixtureReader.reader,
      requestFor(betaFixture),
      betaReview,
      [{ findingIndex: 0, expected: betaFixture.expected, replacement: betaFixture.replacement }],
      [{ findingIndex: 0, side: 'RIGHT' }],
      betaController.signal,
    );

    await vi.waitFor(() => {
      expect(fixtureReader.callsFor(alphaFixture)).toHaveLength(1);
      expect(fixtureReader.callsFor(betaFixture)).toHaveLength(1);
    });

    // Abort alpha after its first read resolves, before its second read begins.
    alphaController.abort(new Error('cancelled between reads'));
    fixtureReader.callsFor(alphaFixture)[0]!.gate.resolve(admittedFor(alphaFixture));
    fixtureReader.callsFor(betaFixture)[0]!.gate.resolve(admittedFor(betaFixture));

    await expect(alphaPending).rejects.toThrow('cancelled between reads');

    await vi.waitFor(() => {
      expect(fixtureReader.callsFor(betaFixture)).toHaveLength(2);
    });
    expect(betaController.signal.aborted).toBe(false);

    fixtureReader.callsFor(betaFixture)[1]!.gate.resolve(admittedFor(betaFixture));
    const betaPayload = await betaPending;
    assertPayload(betaPayload, betaFixture, alphaFixture);

    expect(fixtureReader.callsFor(alphaFixture).map((call) => call.key)).toEqual([
      expectedKey(alphaFixture),
    ]);
    expect(fixtureReader.callsFor(betaFixture).map((call) => call.key)).toEqual([
      expectedKey(betaFixture),
      expectedKey(betaFixture),
    ]);
    expect(fixtureReader.read).toHaveBeenCalledTimes(3);
    expect(fixtureReader.close).not.toHaveBeenCalled();
  });
});
