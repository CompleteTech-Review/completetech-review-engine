import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { runMockReview, type MockReviewResult } from '@ctr/review';
import {
  previewAdmittedSuggestions,
  type SuggestionCandidate,
  type SuggestionRange,
} from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const id = '33333333-3333-3333-3333-333333333333';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const repository = 'acme/repo';
const pullRequestNumber = 12;

const request = {
  tenantId,
  runId,
  expectedRepository: repository,
  expectedPullRequestNumber: pullRequestNumber,
  expectedHeadSha: head,
};

const alphaLines = ['const alphaOne = 10;', 'const alphaTwo = 20;'];
const betaLines = ['const betaStart = 30;', 'const betaEnd = 40;', 'const betaTail = 50;'];
const gammaLines = ['const gammaOnly = 60;'];

const files = [
  { filename: 'src/alpha.js', lines: alphaLines },
  { filename: 'src/beta.js', lines: betaLines },
  { filename: 'src/gamma.js', lines: gammaLines },
] as const;

const blob = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function fileDiff(filename: string, lines: readonly string[]): string {
  const added = lines.map((line) => `+${line}`).join('\n');
  return `diff --git a/${filename} b/${filename}\n--- /dev/null\n+++ b/${filename}\n@@ -0,0 +1,${lines.length} @@\n${added}\n`;
}

function admitted(): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: id,
    repositoryId: id,
    pullNumber: pullRequestNumber,
    headSha: head,
    app: 'review' as const,
    installationId: id,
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
    headSha: head,
    baseSha: base,
    mergeBaseSha: base,
    files: files.map(({ filename, lines }) => {
      const content = `${lines.join('\n')}\n`;
      return {
        filename,
        status: 'added',
        sha: blob(content),
        additions: lines.length,
        deletions: 0,
        changes: lines.length,
        content,
      };
    }),
    diff: files.map(({ filename, lines }) => fileDiff(filename, lines)).join(''),
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: id,
      repositoryId: id,
      pullNumber: pullRequestNumber,
      headSha: head,
      app: 'review',
      installationId: id,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}

function fakeReader() {
  return {
    read: vi.fn(async () => admitted()),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

type Severity = 'low' | 'medium' | 'high';
type EditKey = 'alpha' | 'beta' | 'gamma';

interface EditSpec {
  readonly key: EditKey;
  readonly id: string;
  readonly title: string;
  readonly file: string;
  readonly line: number;
  readonly startLine?: number;
  readonly expected: string;
  readonly replacement: string;
}

const editSpecs: Readonly<Record<EditKey, EditSpec>> = {
  alpha: {
    key: 'alpha',
    id: 'edit-alpha',
    title: 'Update alphaTwo value',
    file: 'src/alpha.js',
    line: 2,
    expected: 'const alphaTwo = 20;',
    replacement: 'const alphaTwo = 200;',
  },
  beta: {
    key: 'beta',
    id: 'edit-beta',
    title: 'Update beta range values',
    file: 'src/beta.js',
    line: 2,
    startLine: 1,
    expected: 'const betaStart = 30;\nconst betaEnd = 40;',
    replacement: 'const betaStart = 300;\nconst betaEnd = 400;',
  },
  gamma: {
    key: 'gamma',
    id: 'edit-gamma',
    title: 'Update gammaOnly value',
    file: 'src/gamma.js',
    line: 1,
    expected: 'const gammaOnly = 60;',
    replacement: 'const gammaOnly = 600;',
  },
};

const unpositionableSpec = {
  id: 'summary-unprovable',
  title: 'Unprovable alphaOne finding',
  file: 'src/alpha.js',
  line: 1,
  startLine: 2, // startLine > line forces summary-only
  expected: 'const alphaOne = 10;',
  replacement: 'const alphaOne = 999;',
} as const;

let baseReview: MockReviewResult;

beforeAll(async () => {
  baseReview = await runMockReview({
    tenantId,
    repository,
    pullRequestNumber,
    headSha: head,
    files: files.map(({ filename, lines }) => ({
      path: filename,
      content: `${lines.join('\n')}\n`,
    })),
  });
});

function buildScenario(
  severities: Readonly<Record<EditKey, Severity>>,
  unpositionableIndex: number,
  overrides: Readonly<Partial<Record<EditKey, { expected?: string; replacement?: string }>>> = {},
) {
  const orderedEdits: EditSpec[] = [editSpecs.alpha, editSpecs.beta, editSpecs.gamma];
  const entries: ({ kind: 'edit'; spec: EditSpec } | { kind: 'unpositionable' })[] =
    orderedEdits.map((spec) => ({ kind: 'edit', spec }));
  entries.splice(unpositionableIndex, 0, { kind: 'unpositionable' });

  const findings: MockReviewResult['findings'][number][] = [];
  const candidates: SuggestionCandidate[] = [];
  const ranges: SuggestionRange[] = [];

  entries.forEach((entry, findingIndex) => {
    if (entry.kind === 'unpositionable') {
      findings.push({
        id: unpositionableSpec.id,
        fingerprint: `fp-${unpositionableSpec.id}`,
        agentId: 'mock-reviewer',
        title: unpositionableSpec.title,
        body: 'Summary-only unprovable occurrence.',
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        status: 'open',
        file: unpositionableSpec.file,
        line: unpositionableSpec.line,
        headSha: head,
      });
      candidates.push({
        findingIndex,
        expected: unpositionableSpec.expected,
        replacement: unpositionableSpec.replacement,
      });
      ranges.push({
        findingIndex,
        side: 'RIGHT',
        startLine: unpositionableSpec.startLine,
      });
      return;
    }

    const { spec } = entry;
    const override = overrides[spec.key];
    findings.push({
      id: spec.id,
      fingerprint: `fp-${spec.id}`,
      agentId: 'mock-reviewer',
      title: spec.title,
      body: `Review note for ${spec.id}.`,
      severity: severities[spec.key],
      evidenceLevel: 'static_tool',
      confidence: 1,
      status: 'open',
      file: spec.file,
      line: spec.line,
      headSha: head,
    });
    candidates.push({
      findingIndex,
      expected: override?.expected ?? spec.expected,
      replacement: override?.replacement ?? spec.replacement,
    });
    ranges.push({
      findingIndex,
      side: 'RIGHT',
      ...(spec.startLine === undefined ? {} : { startLine: spec.startLine }),
    });
  });

  const review: MockReviewResult = {
    ...baseReview,
    runId,
    findings,
    policy: {
      ...baseReview.policy,
      values: {
        ...baseReview.policy.values,
        maxInlineComments: 2,
        minimumSeverity: 'low',
        minimumEvidenceLevel: 'static_tool',
        minimumConfidence: 0.5,
      },
    },
  };

  return { review, candidates, ranges };
}

function expectAdmissionAndNoWrites(
  reader: AdmittedCaptureReader,
  payload: Awaited<ReturnType<typeof previewAdmittedSuggestions>>,
) {
  expect(reader.read).toHaveBeenCalledTimes(2);
  expect(reader.read).toHaveBeenNthCalledWith(
    1,
    { tenantId, runId, expectedHeadSha: head },
    undefined,
  );
  expect(reader.read).toHaveBeenNthCalledWith(
    2,
    { tenantId, runId, expectedHeadSha: head },
    undefined,
  );
  expect(reader.close).not.toHaveBeenCalled();
  expect(payload.review.commit_id).toBe(head);
  expect(payload.writes).toEqual([]);
}

describe('admitted preview inline selection', () => {
  it.each([
    {
      name: 'unpositionable at index 0 with ascending severities (low, medium, high)',
      unpositionableIndex: 0,
      severities: { alpha: 'low', beta: 'medium', gamma: 'high' } as const,
      expectedInline: ['gamma', 'beta'] as const,
      omitted: 'alpha' as const,
    },
    {
      name: 'unpositionable at index 0 with mixed severities (high, low, medium)',
      unpositionableIndex: 0,
      severities: { alpha: 'high', beta: 'low', gamma: 'medium' } as const,
      expectedInline: ['alpha', 'gamma'] as const,
      omitted: 'beta' as const,
    },
    {
      name: 'unpositionable at index 1 with mixed severities (medium, low, high)',
      unpositionableIndex: 1,
      severities: { alpha: 'medium', beta: 'low', gamma: 'high' } as const,
      expectedInline: ['gamma', 'alpha'] as const,
      omitted: 'beta' as const,
    },
    {
      name: 'unpositionable at index 2 with mixed severities (low, high, medium)',
      unpositionableIndex: 2,
      severities: { alpha: 'low', beta: 'high', gamma: 'medium' } as const,
      expectedInline: ['beta', 'gamma'] as const,
      omitted: 'alpha' as const,
    },
  ])(
    'keeps suggestion ownership exact when $name',
    async ({ unpositionableIndex, severities, expectedInline, omitted }) => {
      const reader = fakeReader();
      const { review, candidates, ranges } = buildScenario(severities, unpositionableIndex);

      const payload = await previewAdmittedSuggestions(reader, request, review, candidates, ranges);
      expectAdmissionAndNoWrites(reader, payload);

      const expectedInlineIds = expectedInline.map((key) => editSpecs[key].id);
      const expectedSummaryIds = review.findings
        .filter((finding) => !expectedInlineIds.includes(finding.id))
        .map((finding) => finding.id);

      expect(payload.noiseBudget.maxInlineComments).toBe(2);
      expect(payload.noiseBudget.evaluated).toBe(4);
      expect(payload.noiseBudget.inlineFindingIds).toEqual(expectedInlineIds);
      expect(payload.noiseBudget.summaryFindingIds).toEqual(expectedSummaryIds);
      expect(payload.summary.findings).toEqual({ total: 4, inline: 2, summaryOnly: 2 });
      expect(payload.review.comments).toHaveLength(2);

      expectedInline.forEach((key, commentIndex) => {
        const spec = editSpecs[key];
        const comment = payload.review.comments[commentIndex];
        expect(comment).toBeDefined();
        expect(comment?.path).toBe(spec.file);
        expect(comment?.line).toBe(spec.line);
        expect(comment?.side).toBe('RIGHT');
        expect(comment?.start_line).toBe(spec.startLine);
        expect(comment?.body).toContain(spec.title);
        expect(comment?.body).toContain(`\`\`\`suggestion\n${spec.replacement}\n\`\`\``);
      });

      const omittedReplacement = editSpecs[omitted].replacement;
      for (const comment of payload.review.comments) {
        expect(comment.body).not.toContain(omittedReplacement);
        expect(comment.body).not.toContain(unpositionableSpec.replacement);
      }
    },
  );

  it('produces identical inline ownership when the unpositionable occurrence moves', async () => {
    const severities = { alpha: 'low', beta: 'high', gamma: 'medium' } as const;
    const payloads = [];
    for (const unpositionableIndex of [0, 1, 2, 3]) {
      const reader = fakeReader();
      const { review, candidates, ranges } = buildScenario(severities, unpositionableIndex);
      const payload = await previewAdmittedSuggestions(reader, request, review, candidates, ranges);
      expectAdmissionAndNoWrites(reader, payload);
      payloads.push(payload);
    }

    const baseline = payloads[0]!;
    for (const payload of payloads.slice(1)) {
      expect(payload.noiseBudget.inlineFindingIds).toEqual(baseline.noiseBudget.inlineFindingIds);
      expect(payload.review.comments).toEqual(baseline.review.comments);
    }
  });

  it.each([
    {
      reason: 'wrong expected text',
      rejectedKey: 'beta' as const,
      override: { expected: 'const betaStart = 999;\nconst betaEnd = 40;' },
      severities: { alpha: 'low', beta: 'high', gamma: 'medium' } as const,
      expectedInline: ['beta', 'gamma'] as const,
      omitted: 'alpha' as const,
    },
    {
      reason: 'invalid JS syntax',
      rejectedKey: 'beta' as const,
      override: { replacement: 'const betaStart = ;' },
      severities: { alpha: 'low', beta: 'high', gamma: 'medium' } as const,
      expectedInline: ['beta', 'gamma'] as const,
      omitted: 'alpha' as const,
    },
    {
      reason: 'sanitizer-rejected replacement',
      rejectedKey: 'gamma' as const,
      override: { replacement: 'const gammaOnly = 600;\u0007' },
      severities: { alpha: 'medium', beta: 'low', gamma: 'high' } as const,
      expectedInline: ['gamma', 'alpha'] as const,
      omitted: 'beta' as const,
    },
  ])(
    'preserves the ordinary comment when a selected replacement is rejected ($reason)',
    async ({ rejectedKey, override, severities, expectedInline, omitted }) => {
      const reader = fakeReader();
      const { review, candidates, ranges } = buildScenario(severities, 0, {
        [rejectedKey]: override,
      });

      const payload = await previewAdmittedSuggestions(reader, request, review, candidates, ranges);
      expectAdmissionAndNoWrites(reader, payload);

      const expectedInlineIds = expectedInline.map((key) => editSpecs[key].id);
      const expectedSummaryIds = review.findings
        .filter((finding) => !expectedInlineIds.includes(finding.id))
        .map((finding) => finding.id);

      expect(payload.noiseBudget.inlineFindingIds).toEqual(expectedInlineIds);
      expect(payload.noiseBudget.summaryFindingIds).toEqual(expectedSummaryIds);
      expect(payload.review.comments).toHaveLength(2);

      expectedInline.forEach((key, commentIndex) => {
        const spec = editSpecs[key];
        const comment = payload.review.comments[commentIndex];
        expect(comment).toBeDefined();
        expect(comment?.path).toBe(spec.file);
        expect(comment?.line).toBe(spec.line);
        expect(comment?.side).toBe('RIGHT');
        expect(comment?.start_line).toBe(spec.startLine);
        expect(comment?.body).toContain(spec.title);
        expect(comment?.body).toContain(`Review note for ${spec.id}.`);
        if (key === rejectedKey) {
          expect(comment?.body).not.toContain('```suggestion');
        } else {
          expect(comment?.body).toContain(`\`\`\`suggestion\n${spec.replacement}\n\`\`\``);
        }
      });

      const omittedReplacement = editSpecs[omitted].replacement;
      for (const comment of payload.review.comments) {
        expect(comment.body).not.toContain(omittedReplacement);
        expect(comment.body).not.toContain(unpositionableSpec.replacement);
      }
    },
  );
});
