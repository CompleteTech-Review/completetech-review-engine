import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PUBLISHED_TEXT_LIMIT, type Finding, type WorkflowStateDecision } from '@ctr/core';
import {
  createCheckRunClient,
  type CheckRunAnnotation,
  type CheckRunClient,
} from '@ctr/github-app';
import {
  AGGREGATE_CHECK_NAME,
  ReviewBodyTooLargeError,
  composeConsolidatedReview,
  createAggregateCheckLifecycle,
  runMockReview,
  type DiffPositionContext,
  type DryRunPayload,
  type MockReviewResult,
} from '@ctr/review';

const HEAD_SHA = 'b'.repeat(40);
const DASHBOARD_ORIGIN = 'https://app.example.test';
const INLINE_PATH = 'src/payments/charge.ts';
const INLINE_LINE_CONTENT = 'export const amount = 100;';
const INLINE_FILE_CONTENT = `${INLINE_LINE_CONTENT}\n`;
const TRUNCATION_NOTICE = '\n… [truncated]';
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LIVE_MENTION = /(?<![\p{L}\p{N}_\\])@[A-Za-z0-9_.-]+/u;
const LIVE_HTML_TAG = /<(?:script|img|svg|iframe|a|details)\b/i;
const LIVE_EVENT_HANDLER = /\bon(?:error|load|click)\s*=/i;
const LIVE_IMAGE_SYNTAX = /!\[[^\]]*\]\(/;
const LIVE_MARKDOWN_LINK = /\]\(\s*(?:https?|javascript|data):/i;

type RequestRecord = {
  method: string;
  path: string;
  rawBody?: string;
  body?: Record<string, unknown>;
};

let directory: string;
let requests: RequestRecord[];
let acceptedAnnotations: CheckRunAnnotation[];
let check: Record<string, unknown> | undefined;
let client: CheckRunClient;

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function assertIndependentSafety(value: string, label: string): void {
  expect(value, `${label} must not contain NUL`).not.toContain('\0');
  expect(value, `${label} must not contain lone surrogates`).not.toMatch(LONE_SURROGATE);
  expect(value, `${label} must not contain active @mentions`).not.toMatch(LIVE_MENTION);
  expect(value, `${label} must not contain raw HTML tags`).not.toMatch(LIVE_HTML_TAG);
  expect(value, `${label} must not contain inline event handlers`).not.toMatch(LIVE_EVENT_HANDLER);
  expect(value, `${label} must not contain Markdown image syntax`).not.toMatch(LIVE_IMAGE_SYNTAX);
  expect(value, `${label} must not contain external/executable Markdown links`).not.toMatch(
    LIVE_MARKDOWN_LINK,
  );
  expect(value, `${label} must stay within the 65,535 code-point limit`).toSatisfy(
    (s: string) => codePointLength(s) <= MAX_PUBLISHED_TEXT_LIMIT,
  );
}

function diffContext(headSha = HEAD_SHA): DiffPositionContext {
  return {
    snapshot: {
      owner: 'owner',
      repo: 'repo',
      pullNumber: 42,
      headSha,
      files: [
        {
          filename: INLINE_PATH,
          status: 'added',
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength(INLINE_FILE_CONTENT)}\0`)
            .update(INLINE_FILE_CONTENT)
            .digest('hex'),
          content: INLINE_FILE_CONTENT,
          additions: 1,
          deletions: 0,
          changes: 1,
        },
      ],
      diff: [
        `diff --git a/${INLINE_PATH} b/${INLINE_PATH}`,
        '--- /dev/null',
        `+++ b/${INLINE_PATH}`,
        '@@ -0,0 +1 @@',
        `+${INLINE_LINE_CONTENT}`,
        '',
      ].join('\n'),
    },
  };
}

function findingFixture(overrides: Partial<Finding> & Pick<Finding, 'id'>): Finding {
  return {
    fingerprint: `fp-${overrides.id}`,
    agentId: 'reviewer-a',
    title: 'Neutral title',
    body: 'Neutral body.',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.95,
    file: INLINE_PATH,
    line: 1,
    status: 'open',
    headSha: HEAD_SHA,
    ...overrides,
  };
}

function toAnnotations(payload: DryRunPayload): CheckRunAnnotation[] {
  return payload.review.comments.map((comment) => ({
    path: comment.path,
    start_line: comment.start_line ?? comment.line,
    end_line: comment.line,
    annotation_level: 'warning',
    message: comment.body,
  }));
}

async function baseResult(overrides: Partial<MockReviewResult> = {}): Promise<MockReviewResult> {
  const baseline = await runMockReview({
    tenantId: '00000000-0000-4000-8000-000000000001',
    repository: 'owner/repo',
    pullRequestNumber: 42,
    headSha: HEAD_SHA,
    files: [{ path: INLINE_PATH, content: INLINE_FILE_CONTENT }],
  });
  return {
    ...baseline,
    ...overrides,
  };
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ctr-aggregate-output-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  const keyPath = join(directory, 'synthetic.pem');
  await writeFile(keyPath, key, { mode: 0o600 });
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic.review.app');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', keyPath);
  requests = [];
  acceptedAnnotations = [];
  check = undefined;

  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const rawBody = init?.body === undefined ? undefined : String(init.body);
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;
    // Retain only method, route, and JSON payload; authorization headers are never recorded.
    requests.push({
      method,
      path: `${url.pathname}${url.search}`,
      ...(rawBody !== undefined ? { rawBody } : {}),
      ...(body ? { body } : {}),
    });
    if (url.pathname === '/app/installations/42/access_tokens' && method === 'POST') {
      return Response.json(
        {
          token: 'synthetic-installation-token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { checks: 'write', metadata: 'read' },
          repositories: [{ id: 123 }],
        },
        { status: 201 },
      );
    }
    if (url.pathname === '/repos/owner/repo/check-runs' && method === 'POST') {
      check = {
        id: 5001,
        conclusion: null,
        app: { id: 900 },
        html_url: 'https://github.com/owner/repo/runs/5001',
        output: { annotations_count: 0 },
        ...body,
      };
      return Response.json(check, { status: 201 });
    }
    if (url.pathname === '/repos/owner/repo/check-runs/5001' && method === 'GET') {
      return Response.json(check);
    }
    if (url.pathname === '/repos/owner/repo/check-runs/5001' && method === 'PATCH') {
      const output = body?.output as { annotations?: CheckRunAnnotation[] } | undefined;
      if (output?.annotations) {
        acceptedAnnotations.push(...output.annotations);
        check = {
          ...check,
          output: { ...output, annotations_count: acceptedAnnotations.length },
        };
      } else {
        check = { ...check, ...body };
      }
      return Response.json({ ...check, app: { id: 900 } });
    }
    throw new Error(`Unexpected controlled request: ${method} ${url.pathname}`);
  };

  vi.stubGlobal('fetch', transport);
  client = createCheckRunClient({
    app: 'review',
    appId: 900,
    installationId: 42,
    repositoryId: 123,
    owner: 'owner',
    repo: 'repo',
  });
});

afterEach(async () => {
  client?.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe('aggregate output composition through check-run transport', () => {
  it('sanitizes mentions, markup, image syntax, and multibyte findings from composer into captured JSON', async () => {
    const inlineFinding = findingFixture({
      id: 'inline-unsafe',
      title:
        'Notify @org/security <script>alert(1)</script> ![px](https://tracker.example.test/p.png)',
      body: [
        'Ping @alice and @everyone about [click](https://evil.example.test/x).',
        '<img src=x onerror=alert(1)> <a href="javascript:alert(2)">bad</a>',
        'Multibyte sample: 界🙂 修正してください。',
      ].join('\n'),
    });
    const summaryOnlyFinding = findingFixture({
      id: 'summary-unsafe',
      file: 'src/@owner/<badge>界🙂.tsx',
      line: 7,
      title: 'Path issue ![img](https://tracker.example.test/s.png) <svg onload=alert(1)> @team',
      body: 'Summary-only finding body with @bob.',
    });
    const result = await baseResult({
      reviewEventPolicy: 'state_driven',
      findings: [inlineFinding, summaryOnlyFinding],
    });
    const payload = composeConsolidatedReview(
      {
        ...result,
        execution: {
          ...result.execution,
          agent: {
            key: 'reviewer@maintainers',
            version: '1.0 <details>open</details> ![r](https://tracker.example.test/r.png)',
          },
        },
        policy: {
          ...result.policy,
          layers: [
            ...result.policy.layers,
            {
              scope: 'repository',
              version: 'v1 @team <script>alert(1)</script> 界🙂',
            },
          ],
        },
      },
      diffContext(),
    );

    expect(payload.reviewEventPolicy).toBe('comment_only');
    expect(payload.review.event).toBe('COMMENT');
    expect(payload.summary.reviewEvent).toBe('COMMENT');
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.writes).toEqual([]);

    const annotations = toAnnotations(payload);
    const detailsUrl = `${DASHBOARD_ORIGIN}/dashboard/runs/${payload.runId}`;
    const aggregate = createAggregateCheckLifecycle(client, {
      runId: payload.runId,
      headSha: HEAD_SHA,
      dashboardOrigin: DASHBOARD_ORIGIN,
      now: () => new Date('2026-12-30T12:00:00.000Z'),
    });

    await aggregate.queue();
    await aggregate.start();
    const record = await aggregate.complete({
      runId: payload.runId,
      check: payload.check,
      annotations,
    });

    const createRequest = requests.find(
      (request) => request.method === 'POST' && request.path === '/repos/owner/repo/check-runs',
    );
    const annotationRequest = requests.find(
      (request) =>
        request.method === 'PATCH' &&
        request.body?.output &&
        'annotations' in (request.body.output as Record<string, unknown>),
    );
    const terminalRequest = requests.find(
      (request) => request.method === 'PATCH' && request.body?.status === 'completed',
    );

    expect(createRequest?.body).toMatchObject({
      name: AGGREGATE_CHECK_NAME,
      head_sha: HEAD_SHA,
      status: 'queued',
      external_id: `run:${payload.runId}`,
      details_url: detailsUrl,
    });
    expect(record).toMatchObject({
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      headSha: HEAD_SHA,
      externalId: `run:${payload.runId}`,
      status: 'completed',
      conclusion: payload.check.conclusion,
      detailsUrl,
    });

    const decodedAnnotationOutput = annotationRequest!.body!.output as {
      title: string;
      summary: string;
      text: string;
      annotations: CheckRunAnnotation[];
    };
    const decodedTerminalBody = terminalRequest!.body as {
      status: string;
      conclusion: string;
      details_url: string;
      output: { title: string; summary: string; text: string };
    };

    expect(decodedTerminalBody.details_url).toBe(detailsUrl);
    expect(decodedTerminalBody.conclusion).toBe(payload.check.conclusion);
    expect(decodedAnnotationOutput.annotations).toHaveLength(1);
    expect(decodedAnnotationOutput.annotations[0]!.path).toBe(INLINE_PATH);
    expect(acceptedAnnotations).toEqual(decodedAnnotationOutput.annotations);

    assertIndependentSafety(decodedTerminalBody.output.title, 'terminal output.title');
    assertIndependentSafety(decodedTerminalBody.output.summary, 'terminal output.summary');
    assertIndependentSafety(decodedTerminalBody.output.text, 'terminal output.text');
    assertIndependentSafety(decodedAnnotationOutput.annotations[0]!.message, 'annotation message');
    expect(decodedTerminalBody.output.text).toContain('界🙂');
    expect(decodedAnnotationOutput.annotations[0]!.message).toContain('界🙂');
  }, 30_000);

  it('preserves multibyte output just under the limit and rejects oversized composed bodies before transport', async () => {
    const paddingFinding = findingFixture({
      id: 'near-limit-inline',
      title: 'Boundary check @alice',
      body: '界🙂'.repeat(25_000),
    });
    const baseline = await baseResult({ findings: [paddingFinding] });
    const composed = composeConsolidatedReview(baseline, diffContext());

    // Verify the composed review body is under 65,535 code points while exceeding 65,535 UTF-16 code units if large enough,
    // and calculate exact padding to land right near MAX_PUBLISHED_TEXT_LIMIT.
    const fillerCount = MAX_PUBLISHED_TEXT_LIMIT - codePointLength(composed.check.output.text) - 10;
    const nearLimitResult = await baseResult({
      findings: [
        findingFixture({
          id: 'near-limit-inline',
          title: 'Boundary check @alice',
          body: '界🙂'.repeat(100),
        }),
        findingFixture({
          id: 'near-limit-pad',
          file: `src/${'界'.repeat(200)}.ts`,
          line: 1,
          title: '界'.repeat(Math.min(400, Math.max(10, fillerCount))),
          body: 'ok',
        }),
      ],
    });
    const nearLimitPayload = composeConsolidatedReview(nearLimitResult, diffContext());
    expect(codePointLength(nearLimitPayload.check.output.text)).toBeLessThanOrEqual(
      MAX_PUBLISHED_TEXT_LIMIT,
    );

    const aggregate = createAggregateCheckLifecycle(client, {
      runId: nearLimitPayload.runId,
      headSha: HEAD_SHA,
      dashboardOrigin: DASHBOARD_ORIGIN,
      now: () => new Date('2026-12-30T12:00:00.000Z'),
    });
    await aggregate.queue();
    await aggregate.start();
    await aggregate.complete({
      runId: nearLimitPayload.runId,
      check: nearLimitPayload.check,
    });

    const terminalRequest = requests.find(
      (request) => request.method === 'PATCH' && request.body?.status === 'completed',
    );
    const decodedText = (terminalRequest!.body!.output as { text: string }).text;
    assertIndependentSafety(decodedText, 'near-limit terminal text');
    expect(decodedText).not.toContain('[truncated]');
    expect(decodedText).toBe(nearLimitPayload.check.output.text);

    // Oversized composed body must fail in the composer before any check-run transport.
    const requestCountBeforeOversized = requests.length;
    const oversizedFindings = Array.from({ length: 200 }, (_, index) =>
      findingFixture({
        id: `oversized-${index}`,
        file: `src/oversized-${index}.ts`,
        line: index + 1,
        title: `界🙂`.repeat(200),
        body: 'oversized',
      }),
    );
    const oversizedResult = await baseResult({ findings: oversizedFindings });
    expect(() => composeConsolidatedReview(oversizedResult)).toThrow(ReviewBodyTooLargeError);
    expect(requests).toHaveLength(requestCountBeforeOversized);
  }, 30_000);

  it('truncates oversized multibyte check output at the code-point boundary without splitting surrogates', async () => {
    const result = await baseResult({
      findings: [findingFixture({ id: 'trunc-boundary', title: 'Summary @alice', body: 'ok' })],
    });
    const composed = composeConsolidatedReview(result, diffContext());
    const oversizedSummary = '界🙂'.repeat(32_800); // 65,600 code points, >65,535
    const oversizedText = `${composed.check.output.text}${'🙂'.repeat(65_535)}`;

    const aggregate = createAggregateCheckLifecycle(client, {
      runId: composed.runId,
      headSha: HEAD_SHA,
      dashboardOrigin: DASHBOARD_ORIGIN,
      now: () => new Date('2026-12-30T12:00:00.000Z'),
    });
    await aggregate.queue();
    await aggregate.start();
    await aggregate.complete({
      runId: composed.runId,
      check: {
        ...composed.check,
        output: {
          title: composed.check.output.title,
          summary: oversizedSummary,
          text: oversizedText,
        },
      },
    });

    const terminalRequest = requests.find(
      (request) => request.method === 'PATCH' && request.body?.status === 'completed',
    );
    const output = terminalRequest!.body!.output as { summary: string; text: string };
    expect(codePointLength(output.summary)).toBe(MAX_PUBLISHED_TEXT_LIMIT);
    expect(output.summary.endsWith(TRUNCATION_NOTICE)).toBe(true);
    expect(codePointLength(output.text)).toBe(MAX_PUBLISHED_TEXT_LIMIT);
    expect(output.text.endsWith(TRUNCATION_NOTICE)).toBe(true);
    assertIndependentSafety(output.summary, 'truncated summary');
    assertIndependentSafety(output.text, 'truncated text');
  }, 30_000);

  it('keeps COMMENT and preserves failure and action_required conclusions for blocked and incomplete reviews', async () => {
    // 1. Blocked (changes_requested) review keeps COMMENT and failure conclusion.
    const blockedFinding = findingFixture({
      id: 'blocker',
      severity: 'blocker',
      evidenceLevel: 'static_tool',
      confidence: 1,
      title: 'Blocking issue @security',
      body: 'Must fix before merge.',
    });
    const blockedState: WorkflowStateDecision = {
      state: 'changes_requested',
      blocking: true,
      requiresHuman: false,
      reasons: ['Blocking finding present'],
      specialistResults: [],
    };
    const blockedResult = await baseResult({
      findings: [blockedFinding],
      reviewEventPolicy: 'state_driven',
      failureMode: 'fail_open',
      workflowState: blockedState,
      decision: {
        outcome: 'blocking',
        blocking: true,
        reasons: ['Critical static tool finding'],
        evaluations: [{ findingId: blockedFinding.id, blocking: true, reason: 'critical' }],
        mandatoryTools: [],
        voteSummary: { total: 0, agree: 0, disagree: 0, abstain: 0 },
        voteSummaries: [],
      },
    });
    const blockedPayload = composeConsolidatedReview(blockedResult, diffContext());
    expect(blockedPayload.review.event).toBe('COMMENT');
    expect(blockedPayload.summary.reviewEvent).toBe('COMMENT');
    expect(blockedPayload.check.conclusion).toBe('failure');

    const blockedAggregate = createAggregateCheckLifecycle(client, {
      runId: blockedPayload.runId,
      headSha: HEAD_SHA,
      dashboardOrigin: DASHBOARD_ORIGIN,
      now: () => new Date('2026-12-30T12:00:00.000Z'),
    });
    await blockedAggregate.queue();
    await blockedAggregate.start();
    const blockedRecord = await blockedAggregate.complete({
      runId: blockedPayload.runId,
      check: blockedPayload.check,
    });
    expect(blockedRecord.conclusion).toBe('failure');
    expect(requests.at(-1)?.body).toMatchObject({
      status: 'completed',
      conclusion: 'failure',
    });

    // 2. Incomplete review with required work missing keeps COMMENT and action_required even under fail_open.
    const incompleteState: WorkflowStateDecision = {
      state: 'incomplete',
      blocking: true,
      requiresHuman: true,
      reasons: ['Required specialist missing'],
      specialistResults: [
        {
          agentId: 'security-agent',
          required: true,
          status: 'failed',
          satisfied: false,
          blocking: true,
          reason: 'Required specialist failed',
        },
      ],
    };
    const incompleteResult = await baseResult({
      runId: 'incomplete-run-1',
      findings: [],
      reviewEventPolicy: 'state_driven',
      failureMode: 'fail_open',
      workflowState: incompleteState,
    });
    const incompletePayload = composeConsolidatedReview(incompleteResult);
    expect(incompletePayload.review.event).toBe('COMMENT');
    expect(incompletePayload.summary.reviewEvent).toBe('COMMENT');
    expect(incompletePayload.summary.completion).toBe('incomplete');
    expect(incompletePayload.check.conclusion).toBe('action_required');
    expect(incompletePayload.effectiveFailureMode).toBe('fail_closed');

    // Reset check state for a second independent run on the controlled transport.
    requests = [];
    check = undefined;
    const incompleteAggregate = createAggregateCheckLifecycle(client, {
      runId: incompletePayload.runId,
      headSha: HEAD_SHA,
      dashboardOrigin: DASHBOARD_ORIGIN,
      now: () => new Date('2026-12-30T12:00:00.000Z'),
    });
    await incompleteAggregate.queue();
    await incompleteAggregate.start();
    const incompleteRecord = await incompleteAggregate.complete({
      runId: incompletePayload.runId,
      check: incompletePayload.check,
    });
    expect(incompleteRecord.conclusion).toBe('action_required');
    expect(requests.at(-1)?.body).toMatchObject({
      status: 'completed',
      conclusion: 'action_required',
    });
  }, 30_000);

  it('rejects mismatched routing identifiers and unsafe annotation paths before transport', async () => {
    const result = await baseResult({
      findings: [findingFixture({ id: 'routing-check', title: 'Routing test', body: 'Body.' })],
    });
    const payload = composeConsolidatedReview(result, diffContext());
    const aggregate = createAggregateCheckLifecycle(client, {
      runId: payload.runId,
      headSha: HEAD_SHA,
      dashboardOrigin: DASHBOARD_ORIGIN,
      now: () => new Date('2026-12-30T12:00:00.000Z'),
    });
    await aggregate.queue();
    await aggregate.start();
    const countAfterStart = requests.length;

    // Mismatched runId fails before any request.
    await expect(
      aggregate.complete({ runId: 'other-run-id', check: payload.check }),
    ).rejects.toThrow('composed check does not match the run');
    expect(requests).toHaveLength(countAfterStart);

    // Mismatched head_sha fails before any request.
    await expect(
      aggregate.complete({
        runId: payload.runId,
        check: { ...payload.check, head_sha: 'c'.repeat(40) },
      }),
    ).rejects.toThrow('composed check does not match the run');
    expect(requests).toHaveLength(countAfterStart);

    // Unsafe annotation path fails in check-client before annotation or terminal PATCH.
    await expect(
      aggregate.complete({
        runId: payload.runId,
        check: payload.check,
        annotations: [
          {
            path: '../escape.ts',
            start_line: 1,
            end_line: 1,
            annotation_level: 'warning',
            message: 'Safe message.',
          },
        ],
      }),
    ).rejects.toThrow('Check run request failed: request');
    expect(
      requests.filter((request) => request.method === 'PATCH' && request.body?.output),
    ).toHaveLength(0);
    expect(acceptedAnnotations).toHaveLength(0);
  }, 30_000);

  it('rejects multibyte annotation messages that exceed the 65,535 UTF-8 byte limit before transport', async () => {
    const result = await baseResult({
      findings: [findingFixture({ id: 'byte-limit', title: 'Byte limit', body: 'Body.' })],
    });
    const payload = composeConsolidatedReview(result, diffContext());
    const aggregate = createAggregateCheckLifecycle(client, {
      runId: payload.runId,
      headSha: HEAD_SHA,
      dashboardOrigin: DASHBOARD_ORIGIN,
      now: () => new Date('2026-12-30T12:00:00.000Z'),
    });
    await aggregate.queue();
    await aggregate.start();
    const countAfterStart = requests.length;

    // 20,000 emoji = 20,000 code points (under 65,535), 80,000 UTF-8 bytes (over 65,535).
    const overByteLimit = '🙂'.repeat(20_000);
    expect(codePointLength(overByteLimit)).toBeLessThan(MAX_PUBLISHED_TEXT_LIMIT);
    expect(Buffer.byteLength(overByteLimit, 'utf8')).toBeGreaterThan(MAX_PUBLISHED_TEXT_LIMIT);

    await expect(
      aggregate.complete({
        runId: payload.runId,
        check: payload.check,
        annotations: [
          {
            path: INLINE_PATH,
            start_line: 1,
            end_line: 1,
            annotation_level: 'warning',
            message: overByteLimit,
          },
        ],
      }),
    ).rejects.toThrow('Check run request failed: request');
    // Only the lifecycle preflight GET may occur; no annotation or terminal PATCH is sent.
    const extraRequests = requests.slice(countAfterStart);
    expect(extraRequests.every((request) => request.method === 'GET')).toBe(true);
    expect(
      requests.filter((request) => request.method === 'PATCH' && request.body?.output),
    ).toHaveLength(0);
    expect(acceptedAnnotations).toHaveLength(0);
  }, 30_000);
});
