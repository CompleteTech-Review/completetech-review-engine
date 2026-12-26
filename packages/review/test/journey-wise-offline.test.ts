import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  FixtureReviewGateway,
  MockProviderAdapter,
  buildReviewRequest,
  composeConsolidatedReview,
  definePromptFixtures,
  runMockReview,
} from '../src/index.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const FILE = 'src/draft-save.ts';
const SEED_HEAD = 'a'.repeat(40);
const CONTROL_HEAD = 'b'.repeat(40);
const TITLE = 'Tell authors to select Save draft again after a failed save';

const seedFiles = [
  { path: FILE, content: "export const saveFailure = 'Your draft could not be saved.';\n" },
];
const controlFiles = [
  {
    path: FILE,
    content:
      "export const saveFailure = 'Your draft could not be saved. Select Save draft again.';\n",
  },
];

// Scripted responses exercise the review path and card, independently of detection quality.
const fixtures = definePromptFixtures([
  {
    request: buildReviewRequest(seedFiles),
    fixture: {
      outcome: 'success',
      text: JSON.stringify({
        findings: [
          {
            rule: 'usability/draft-save-retry',
            file: FILE,
            line: 1,
            title: TITLE,
            body: 'The failure message leaves authors without a next step.',
            severity: 'medium',
            source: 'model',
            confidence: 0.9,
          },
        ],
      }),
      usage: { inputTokens: 100, outputTokens: 50 },
    },
  },
  {
    request: buildReviewRequest(controlFiles),
    fixture: {
      outcome: 'success',
      text: JSON.stringify({ findings: [] }),
      usage: { inputTokens: 100, outputTokens: 10 },
    },
  },
]);

async function reviewDraftSave(files: typeof seedFiles, headSha: string) {
  const result = await runMockReview(
    {
      tenantId: 'synthetic',
      repository: 'example/drafts',
      pullRequestNumber: 1,
      headSha,
      files,
    },
    new FixtureReviewGateway(new MockProviderAdapter({ fixtures })),
  );
  const card = composeConsolidatedReview(result, syntheticDiffContext(result));
  return { result, card };
}

describe('offline draft-save recovery review', () => {
  it('renders the scripted retry advisory as one summary-only comment', async () => {
    const { result, card } = await reviewDraftSave(seedFiles, SEED_HEAD);

    expect(result.execution.agent.key).toBe('mock-reviewer');
    expect(result.findings).toHaveLength(1);
    const finding = result.findings[0]!;
    expect(finding).toMatchObject({
      agentId: 'mock-reviewer',
      evidenceLevel: 'model_inferred',
      file: FILE,
      headSha: SEED_HEAD,
      line: 1,
      severity: 'medium',
      title: TITLE,
    });
    expect(result.lifecycles).toHaveLength(1);
    const lifecycle = result.lifecycles[0]!;
    expect(lifecycle).toMatchObject({ findingId: finding.id, state: 'verification' });
    expect(lifecycle.events.map(({ toState }) => toState)).toEqual(['detected', 'verification']);

    expect(card.dryRun).toBe(true);
    expect(card.summary).toMatchObject({
      headSha: SEED_HEAD,
      blocking: false,
      findings: { total: 1, inline: 0, summaryOnly: 1 },
    });
    expect(card.check.head_sha).toBe(SEED_HEAD);
    expect(card.review).toMatchObject({ event: 'COMMENT', commit_id: SEED_HEAD, comments: [] });
    expect(card.review.body).toContain('agent mock-reviewer@');
    expect(card.review.body).toContain('### Summary-only findings');
    expect(card.review.body).toContain(`| medium | model_inferred | ${FILE}:1 | ${TITLE} |`);
    expect(card.lifecycleEvents).toEqual([]);
    expect(card.writes).toEqual([]);
  }, 15_000);

  it('renders a clean consolidated comment for copy with retry guidance', async () => {
    const { result, card } = await reviewDraftSave(controlFiles, CONTROL_HEAD);

    expect(result.findings).toEqual([]);
    expect(result.lifecycles).toEqual([]);
    expect(card.dryRun).toBe(true);
    expect(card.summary).toMatchObject({
      headSha: CONTROL_HEAD,
      blocking: false,
      findings: { total: 0, inline: 0, summaryOnly: 0 },
    });
    expect(card.check.head_sha).toBe(CONTROL_HEAD);
    expect(card.review).toMatchObject({ event: 'COMMENT', commit_id: CONTROL_HEAD, comments: [] });
    expect(card.review.body).toContain('No summary-only findings.');
    expect(card.review.body).not.toContain(TITLE);
    expect(card.lifecycleEvents).toEqual([]);
    expect(card.writes).toEqual([]);
  }, 15_000);
});

describe('JourneyWise offline evidence note', () => {
  it('links the existing artifacts and identifies the remaining acceptance evidence', async () => {
    const noteUrl = new URL('../../../docs/evaluation/journey-wise-offline.md', import.meta.url);
    const note = await readFile(noteUrl, 'utf8');
    const [existing, remaining] = note.split('## Evidence still needed');
    expect(remaining).toBeDefined();
    for (const path of [
      '../../schemas/specialists/agent-journey-wise.v1.json',
      '../../packages/core/src/interview-rubrics/journey-wise.ts',
    ]) {
      expect(existing).toContain(`](${path})`);
      expect((await readFile(new URL(path, noteUrl), 'utf8')).length).toBeGreaterThan(0);
    }
    expect(remaining).toMatch(/executable review rubric/i);
    expect(remaining).toMatch(/Tier 0/);
    expect(remaining).toMatch(/head-bound customer CI/);
    expect(remaining).toMatch(/precision[\s\S]*recall floor/);
  });
});
