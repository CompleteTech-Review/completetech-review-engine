import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '@ctr/core';
import { runCli } from '../src/cli.js';
import { runMockReview } from '../src/pipeline.js';
import { composeConsolidatedReview, ReviewBodyTooLargeError } from '../src/publisher.js';
import type { MockReviewResult, ReviewInput } from '../src/types.js';
import {
  activeMarkdownNodes,
  activeReferences,
  publicationCases,
  renderedText,
} from './support/publication-fuzz.js';

const fixture: ReviewInput = {
  tenantId: 'tenant-fuzz',
  repository: 'CompleteTech-Review/sandbox',
  pullRequestNumber: 399,
  headSha: 'a'.repeat(40),
  files: [{ path: 'src/eval.ts', content: 'export const run = (input: string) => eval(input);\n' }],
  mandatoryTools: [{ tool: 'tests', status: 'missing' }],
  failureMode: 'fail_open',
};
let baseline: MockReviewResult;
beforeAll(async () => {
  baseline = await runMockReview(fixture);
}, 15_000);

function assertSafe(text: string, id: string, trustedPullRequest?: number): void {
  expect(activeMarkdownNodes(text), id).toEqual([]);
  // The composer deliberately adds its trusted current-PR reference. It is not
  // model-derived input and is the only active reference allowed here.
  const untrusted =
    trustedPullRequest === undefined
      ? text
      : text.replace(`#${trustedPullRequest}.`, 'CURRENT_PR.');
  expect(activeReferences(untrusted), id).toBe(false);
  const rendered = renderedText(text);
  expect(rendered, id).not.toContain('syntheticsecret');
  // This sentinel covers GFM bare autolinks, which CommonMark deliberately lacks.
  expect(rendered, id).not.toMatch(/(?:https?:\/\/|www\.)tracker\.invalid/);
  expect(rendered, id).not.toContain('ghp_' + 'x'.repeat(36));
}

function assertInlineOccurrences(
  result: MockReviewResult,
  payload: ReturnType<typeof composeConsolidatedReview>,
  id: string,
): void {
  expect(payload.review.comments.length, id).toBe(payload.noiseBudget.inlineFindingIds.length);
  payload.review.comments.forEach((comment, position) => {
    const selectedId = payload.noiseBudget.inlineFindingIds[position];
    const matching = result.findings
      .map((finding, index) => ({ finding, index }))
      .filter(({ finding }) => finding.id === selectedId);
    expect(matching, id).toHaveLength(1);
    const selected = matching[0]!;
    const content = renderedText(comment.body);
    for (const [index] of result.findings.entries()) {
      const expected = index === selected.index ? 1 : 0;
      expect(content.split(`EvidenceTitle${index}`).length - 1, id).toBe(expected);
      expect(content.split(`EvidenceBody${index}`).length - 1, id).toBe(expected);
    }
    // A structural API path must address this selected occurrence exactly.
    expect(comment.path, id).toBe(selected.finding.file);
  });
}

function assertFindingRows(result: MockReviewResult, body: string, id: string): void {
  // The composer emits one physical line per row; CommonMark does not parse GFM tables.
  const rows = body
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map(renderedText);
  for (const [index] of result.findings.entries()) {
    const title = `EvidenceTitle${index}`;
    const matching = rows.filter((row) => row.includes(title));
    expect(matching, id).toHaveLength(1);
    for (const [pathIndex] of result.findings.entries()) {
      expect(matching[0]!.split(`EvidencePath${pathIndex}`).length - 1, id).toBe(
        index === pathIndex ? 1 : 0,
      );
    }
  }
}

describe('deterministic publication adversaries', () => {
  it('the independent oracle rejects active markup but accepts escaped literal code', () => {
    expect(activeMarkdownNodes('[link](https://tracker.invalid) ![image](x) <img src=x>')).toEqual([
      'link',
      'image',
      'html_inline',
    ]);
    expect(activeReferences('@octocat #123 GH-456')).toBe(true);
    expect(activeMarkdownNodes('`<img src=x>` \\[literal\\]')).toEqual([]);
  });

  it('the credential oracle rejects escaped tokens that are reconstructed when rendered', () => {
    const token = 'ghp_' + 'x'.repeat(36);
    const escaped = token.replace('_', '\\_');
    expect(renderedText(escaped).trim()).toBe(token);
    expect(() => assertSafe(escaped, 'escaped credential')).toThrow();
  });

  it('rejects the existing secret canary prefix in a focused truncation control', () => {
    const input = 'password=syntheticsecret';
    const assertNoCanaryPrefix = (text: string) => expect(renderedText(text)).not.toContain('synt');
    assertNoCanaryPrefix(sanitizePublishedText(input, { maxLength: 13 }));
    expect(() => assertNoCanaryPrefix(input.slice(0, 13))).toThrow();
  });

  it.each(publicationCases())('sanitizes $id across code-point boundaries', ({ id, input }) => {
    for (const maxLength of [1, 7, 31, 127, 4000]) {
      const text = sanitizePublishedText(input, { maxLength });
      assertSafe(text, `${id}/${maxLength}`);
      expect(Array.from(text).length).toBeLessThanOrEqual(maxLength);
    }
  });

  it('keeps deeply nested and maximum-length Unicode adversaries inside the output contract', () => {
    for (const input of [
      '> '.repeat(80) + '[deep](https://tracker.invalid) @octocat',
      '*'.repeat(5000) + '<img src="https://tracker.invalid">',
      '😀'.repeat(65540) + '<img src=x>',
      'safe '.repeat(13000) + 'password=syntheticsecret',
    ]) {
      const output = sanitizePublishedText(input, { maxLength: 65535 });
      assertSafe(output, 'large adversary');
      expect(Array.from(output).length).toBeLessThanOrEqual(65535);
    }
  });

  it.each([0, 1, 2])(
    'keeps composition safe and complete with inline budget %i',
    (maxInlineComments) => {
      for (const { id, input } of publicationCases()) {
        const result: MockReviewResult = {
          ...baseline,
          repository: `EvidenceRepository ${input}`,
          execution: {
            ...baseline.execution,
            agent: { ...baseline.execution.agent, key: `EvidenceAgent ${input}` },
          },
          policy: {
            ...baseline.policy,
            values: { ...baseline.policy.values, maxInlineComments },
            layers: [{ scope: 'request', version: `EvidencePolicy ${input}` }],
          },
          findings: baseline.findings.map((finding, index) => ({
            ...finding,
            severity: 'high',
            evidenceLevel: 'static_tool',
            confidence: 1,
            title: `EvidenceTitle${index} ${input}`,
            body: `EvidenceBody${index} ${input}`,
            file: `src/EvidencePath${index}/${input}`,
          })),
        };
        const before = structuredClone(result);
        const payload = composeConsolidatedReview(result);
        const published = renderedText(payload.review.body);
        expect(published, id).toContain('EvidenceRepository');
        expect(published, id).toContain('EvidenceAgent');
        expect(published, id).toContain('EvidencePolicy');
        result.findings.forEach((_, index) => {
          expect(published.split(`EvidenceTitle${index}`).length - 1, id).toBe(1);
          expect(published.split(`EvidencePath${index}`).length - 1, id).toBe(1);
        });
        assertFindingRows(result, payload.review.body, id);
        assertInlineOccurrences(result, payload, id);
        for (const text of [
          payload.review.body,
          ...payload.review.comments.map((comment) => comment.body),
          payload.check.output.title,
          payload.check.output.summary,
        ]) {
          assertSafe(text, id, fixture.pullRequestNumber);
          expect(Array.from(text).length).toBeLessThanOrEqual(65535);
        }
        expect(payload.summary.findings.total, id).toBe(result.findings.length);
        expect(payload.summary.findings.inline + payload.summary.findings.summaryOnly, id).toBe(
          result.findings.length,
        );
        expect(payload.review.comments.length, id).toBe(maxInlineComments);
        expect(payload.summary.findings.inline, id).toBe(maxInlineComments);
        expect(payload.summary.findings.summaryOnly, id).toBe(
          result.findings.length - maxInlineComments,
        );
        expect(
          [
            ...payload.noiseBudget.inlineFindingIds,
            ...payload.noiseBudget.summaryFindingIds,
          ].sort(),
          id,
        ).toEqual(result.findings.map((finding) => finding.id).sort());
        expect(payload.review.commit_id, id).toBe(fixture.headSha);
        expect(payload.check.head_sha, id).toBe(fixture.headSha);
        expect(payload.summary.workflowState, id).toBe('incomplete');
        expect(payload.summary.completion, id).toBe('incomplete');
        expect(payload.effectiveFailureMode, id).toBe('fail_closed');
        expect(payload.check.conclusion, id).toBe('action_required');
        expect(payload.summary.blocking, id).toBe(true);
        expect(payload.check.output.text, id).toBe(payload.review.body);
        expect(result).toEqual(before);
      }
    },
  );

  it('redacts overlong adjacent credential keys in actual composed publication fields', () => {
    for (const length of [0, 500, 501, 502, 1101]) {
      for (const quoted of [false, true]) {
        const name = `${'A'.repeat(length)}secret`;
        const key = quoted ? `"${name}"` : name;
        for (const quote of ['"', "'", '&quot;', '&apos;', '&#34;', '&#39;', '&#x22;', '&#x27;']) {
          const input = `password=syntheticfirstvalue,${key} = ${quote}syntheticsecondvalue synthetictailvalue${quote}`;
          const result: MockReviewResult = {
            ...baseline,
            repository: input,
            execution: {
              ...baseline.execution,
              agent: { ...baseline.execution.agent, key: input },
            },
            policy: {
              ...baseline.policy,
              values: { ...baseline.policy.values, maxInlineComments: 1 },
              layers: [{ scope: 'request', version: input }],
            },
            findings: baseline.findings.map((finding) => ({
              ...finding,
              severity: 'high',
              evidenceLevel: 'static_tool',
              confidence: 1,
              title: input,
              body: input,
              file: `src/${input}`,
            })),
          };
          const payload = composeConsolidatedReview(result);
          expect(payload.review.comments).toHaveLength(1);
          for (const text of [
            payload.review.body,
            ...payload.review.comments.map((comment) => comment.body),
            payload.check.output.title,
            payload.check.output.summary,
            payload.check.output.text ?? '',
          ]) {
            const rendered = renderedText(text);
            expect(rendered).not.toContain('syntheticfirstvalue');
            expect(rendered).not.toContain('syntheticsecondvalue');
            expect(rendered).not.toContain('synthetictailvalue');
            expect(rendered).not.toContain('CTRNAME');
          }
        }
      }
    }
  });

  it('retains token association across mixed encoding and internal formatting in publication', () => {
    const prefix = `ghs_${'A'.repeat(36)}`;
    for (const suffix of [
      '&#46;PublicationTailCanary',
      String.raw`\_PublicationTailCanary`,
      '**PublicationTailCanary**',
    ]) {
      const input = `${prefix}${suffix}, keep=evidence END`;
      const payload = composeConsolidatedReview({
        ...baseline,
        repository: input,
        policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
        findings: baseline.findings.map((finding) => ({
          ...finding,
          severity: 'high',
          evidenceLevel: 'static_tool',
          confidence: 1,
          title: input,
          body: input,
        })),
      });
      expect(payload.review.comments).toHaveLength(1);
      for (const text of [
        payload.review.body,
        payload.review.comments[0]!.body,
        payload.check.output.summary,
        payload.check.output.text ?? '',
      ]) {
        const rendered = renderedText(text);
        expect(rendered).not.toContain('PublicationTailCanary');
        expect(rendered).not.toContain('AAAA');
        if (text !== payload.check.output.summary) {
          expect(rendered).toContain('keep=evidence END');
        }
      }
    }
  });

  it.each(['cutoffs', 'aliases', 'code', 'proseEmphasis', 'proseCode', 'proseLongCode'] as const)(
    'protects %s through public composition',
    (kind) => {
      const cutoffs: string[] = [];
      for (const marker of ['**', '~~', '`'.repeat(4)]) {
        for (const unit of [marker, '&#46;', '&period;']) {
          for (let split = 0; split < unit.length; split++) {
            const start = `ghs_${'A'.repeat(36)}${marker}PayloadCanary`;
            cutoffs.push(
              start + 'X'.repeat(15999 - split - start.length) + unit + `Tail${marker} END`,
            );
          }
        }
      }
      const prose = (marker: string) =>
        [' ', '&#32;'].map(
          (separator) =>
            `ghs_${'A'.repeat(36)}${marker}PayloadCanary${separator}ordinary evidence${marker} keep=evidence`,
        );
      const inputs = {
        cutoffs,
        proseEmphasis: prose('**'),
        proseCode: prose('`'.repeat(4)),
        proseLongCode: prose('`'.repeat(20)),
        aliases: [
          `"${'A'.repeat(501)}secret password=CanaryEmbedded"=value keep=evidence`,
          `"secret password=CanaryEmbedded ${'A'.repeat(501)}"=value keep=evidence`,
        ],
        code: [4, 5, 20].map(
          (width) =>
            `ghs_${'A'.repeat(36)}${'`'.repeat(width)}PayloadCanary${'`'.repeat(width)}, keep=evidence`,
        ),
      };
      for (const input of inputs[kind]) {
        const payload = composeConsolidatedReview({
          ...baseline,
          repository: input,
          policy: {
            ...baseline.policy,
            values: { ...baseline.policy.values, maxInlineComments: 1 },
          },
          findings: baseline.findings.map((finding) => ({
            ...finding,
            severity: 'high',
            evidenceLevel: 'static_tool',
            confidence: 1,
            title: input,
            body: input,
          })),
        });
        expect(payload.review.comments).toHaveLength(1);
        for (const text of [
          payload.review.body,
          payload.review.comments[0]!.body,
          payload.check.output.text ?? '',
        ]) {
          const rendered = renderedText(text);
          expect(rendered).not.toContain('CanaryEmbedded');
          expect(rendered).not.toContain('PayloadCanary');
          if (input.includes('ordinary evidence')) expect(rendered).toContain('ordinary evidence');
          if (input.endsWith('keep=evidence')) expect(rendered).toContain('keep=evidence');
        }
      }
    },
  );

  it.each(['zeroWidthCut', 'privateCut', 'markupCut', 'paddedCode', 'punctuation'] as const)(
    'protects %s normalization through public composition',
    (kind) => {
      const prefix = `ghs_${'A'.repeat(36)}`;
      const cases = {
        zeroWidthCut: [
          `${prefix}**PayloadCanary${'X\u200b\u200b'.repeat(16000)}** END`,
          `${prefix}\`\`\`\` PayloadCanary${'X\u200b\u200b'.repeat(16000)} \`\`\`\` END`,
        ],
        privateCut: [`${prefix}**PayloadCanary${'X\ue000\ue000'.repeat(16000)}** END`],
        markupCut: [`g&#104;s_${'A'.repeat(36)}**PayloadCanary${'X'.repeat(5000)}** END`],
        paddedCode: [1, 2, 4, 20].flatMap((width) =>
          [' ', '\n'].map(
            (pad) =>
              `${prefix}${'`'.repeat(width)}${pad}PayloadCanary${pad}${'`'.repeat(width)}TrailingCanary, keep=evidence`,
          ),
        ),
        punctuation: ['!', '?', '/', '(', ')', '@'].map(
          (punctuation) =>
            `${prefix}**PayloadCanary${punctuation} ordinary evidence**, keep=evidence`,
        ),
      };
      for (const input of cases[kind]) {
        const payload = composeConsolidatedReview({
          ...baseline,
          repository: input,
          policy: {
            ...baseline.policy,
            values: { ...baseline.policy.values, maxInlineComments: 1 },
          },
          findings: baseline.findings.map((finding) => ({
            ...finding,
            severity: 'high',
            evidenceLevel: 'static_tool',
            confidence: 1,
            title: input,
            body: input,
          })),
        });
        expect(payload.review.comments).toHaveLength(1);
        for (const text of [
          payload.review.body,
          payload.review.comments[0]!.body,
          payload.check.output.text ?? '',
        ]) {
          const rendered = renderedText(text);
          expect(rendered).not.toContain('PayloadCanary');
          expect(rendered).not.toContain('TrailingCanary');
          if (input.endsWith('keep=evidence')) expect(rendered).toContain('keep=evidence');
          if (input.includes('ordinary evidence')) expect(rendered).toContain('ordinary evidence');
        }
      }
    },
  );

  it('rejects comments attached to another selected occurrence path', () => {
    const result: MockReviewResult = {
      ...baseline,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 2 } },
      findings: baseline.findings.map((finding, index) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title: `EvidenceTitle${index}`,
        body: `EvidenceBody${index}`,
        file: `src/EvidencePath${index}.ts`,
      })),
    };
    const payload = composeConsolidatedReview(result);
    expect(payload.review.comments).toHaveLength(2);
    assertInlineOccurrences(result, payload, 'original');
    const [first, second] = payload.review.comments;
    const swapped = {
      ...payload,
      review: {
        ...payload.review,
        comments: [
          { ...first!, path: second!.path },
          { ...second!, path: first!.path },
        ],
      },
    };
    expect(() => assertInlineOccurrences(result, swapped, 'swapped paths')).toThrow();
    const mixed = {
      ...payload,
      review: {
        ...payload.review,
        comments: [{ ...first!, body: `${first!.body}\n\n${second!.body}` }, second!],
      },
    };
    expect(() => assertInlineOccurrences(result, mixed, 'mixed bodies')).toThrow();
    const swappedBodies = {
      ...payload,
      review: {
        ...payload.review,
        comments: [
          { ...first!, body: second!.body },
          { ...second!, body: first!.body },
        ],
      },
    };
    expect(() => assertInlineOccurrences(result, swappedBodies, 'swapped bodies')).toThrow();
    assertFindingRows(result, payload.review.body, 'original rows');
    const swappedRows = payload.review.body
      .replace('EvidencePath0', 'TemporaryPath')
      .replace('EvidencePath1', 'EvidencePath0')
      .replace('TemporaryPath', 'EvidencePath1');
    expect(() => assertFindingRows(result, swappedRows, 'swapped rows')).toThrow();
    const summaryOnly = composeConsolidatedReview({
      ...result,
      policy: { ...result.policy, values: { ...result.policy.values, maxInlineComments: 0 } },
    });
    assertFindingRows(result, summaryOnly.review.body, 'summary-only rows');
    const swappedSummary = summaryOnly.review.body
      .replace('EvidencePath0', 'TemporaryPath')
      .replace('EvidencePath1', 'EvidencePath0')
      .replace('TemporaryPath', 'EvidencePath1');
    expect(() => assertFindingRows(result, swappedSummary, 'swapped summary-only rows')).toThrow();
  });

  it('keeps missing required work non-passing even without a blocking finding', async () => {
    const result = await runMockReview({
      ...fixture,
      files: [{ path: 'src/clean.ts', content: 'export const answer = 42;\n' }],
    });
    expect(result.decision.evaluations.every((finding) => !finding.blocking)).toBe(true);
    const payload = composeConsolidatedReview(result);
    expect(payload.summary.workflowState).toBe('incomplete');
    expect(payload.summary.completion).toBe('incomplete');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
    expect(payload.check.conclusion).toBe('action_required');
  });

  it('rejects oversized summary-only composition without dropping evidence or returning a payload', () => {
    const result: MockReviewResult = {
      ...baseline,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 0 } },
      findings: Array.from({ length: 400 }, (_, index) => ({
        ...baseline.findings[0]!,
        id: `oversized-${index}`,
        title: 'Evidence'.repeat(70),
      })),
    };
    const before = JSON.stringify(result);
    expect(() => composeConsolidatedReview(result)).toThrow(ReviewBodyTooLargeError);
    expect(JSON.stringify(result)).toBe(before);
    expect(result.decision.blocking).toBe(true);
  });

  it('runs CLI artifacts through the same safe composer and leaves unrelated files untouched', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-publication-fuzz-'));
    try {
      const path = join(directory, 'input.json');
      const artifacts = join(directory, 'artifacts');
      const marker = join(directory, 'unrelated.txt');
      writeFileSync(marker, 'preserve me');
      writeFileSync(
        path,
        JSON.stringify({
          ...fixture,
          policyLayers: [
            { scope: 'request', version: '<img src=x> @octocat', values: { maxInlineComments: 0 } },
          ],
        }),
      );
      const summary = await runCli(path, artifacts);
      const payload = JSON.parse(readFileSync(summary.artifact, 'utf8')) as {
        review: { body: string };
        summary: { workflowState: string; completion: string };
        effectiveFailureMode: string;
        check: { conclusion: string };
      };
      assertSafe(payload.review.body, 'CLI artifact', fixture.pullRequestNumber);
      expect(summary.mergeBlocking).toBe(true);
      expect(summary.completion).toBe('incomplete');
      expect(payload.summary.workflowState).toBe('incomplete');
      expect(payload.summary.completion).toBe('incomplete');
      expect(payload.effectiveFailureMode).toBe('fail_closed');
      expect(payload.check.conclusion).toBe('action_required');
      const existing = readdirSync(artifacts);
      const previousArtifact = readFileSync(summary.artifact, 'utf8');
      writeFileSync(
        path,
        JSON.stringify({
          ...fixture,
          policyLayers: [{ scope: 'request', version: 'fuzz', values: { maxInlineComments: 0 } }],
          files: Array.from({ length: 100 }, (_, index) => ({
            path: `src/fuzz-${index}-${'x'.repeat(800)}.ts`,
            content: `export const run${index} = (input: string) => eval(input);\n`,
          })),
        }),
      );
      await expect(runCli(path, artifacts)).rejects.toBeInstanceOf(ReviewBodyTooLargeError);
      expect(readdirSync(artifacts)).toEqual(existing);
      expect(readFileSync(summary.artifact, 'utf8')).toBe(previousArtifact);
      expect(readFileSync(marker, 'utf8')).toBe('preserve me');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('removable control entity publication boundaries (#1186)', () => {
  it.each(['&#x200b;', '&#8203;', '&ZeroWidthSpace;', '&#xE000;', '&#173;', '&#xFE0F;'])(
    'does not publish token fragments after removable control %s',
    (entity) => {
      const prefix = `ghs_${'A'.repeat(36)}`;
      const tail = 'EntityPayloadCanary_EntitySignatureCanary';
      const ticks = '`'.repeat(4);
      for (const token of [
        `${prefix}${entity}${tail}`,
        `${prefix}**${entity}${tail}**`,
        `${prefix}${ticks}${entity}${tail}${ticks}`,
        `${prefix}**${entity}**${tail}`,
        `${prefix}${ticks}${entity}${ticks}${tail}`,
      ]) {
        const input = `${token}, keep=evidence END`;
        const payload = composeConsolidatedReview({
          ...baseline,
          repository: input,
          policy: {
            ...baseline.policy,
            values: { ...baseline.policy.values, maxInlineComments: 1 },
          },
          findings: baseline.findings.map((finding) => ({
            ...finding,
            severity: 'high',
            evidenceLevel: 'static_tool',
            confidence: 1,
            title: input,
            body: input,
          })),
        });
        expect(payload.review.comments).toHaveLength(1);
        for (const text of [
          payload.review.body,
          payload.review.comments[0]!.body,
          payload.check.output.text ?? '',
        ]) {
          const rendered = renderedText(text);
          expect(rendered, input).not.toContain('EntityPayloadCanary');
          expect(rendered, input).not.toContain('EntitySignatureCanary');
          expect(rendered, input).toContain('keep=evidence END');
        }
      }
    },
  );
});

describe('encoded escape publication regressions (#1186)', () => {
  it.each([
    'secret=&quot;ScalarHeadCanary &bsol;&quot;quoted ScalarTailCanary&quot; keep=evidence END',
    'secret="ScalarHeadCanary &#92;"quoted ScalarTailCanary" keep=evidence END',
    'secret=&quot;ScalarHeadCanary &bsol;&#x200b;&quot;quoted ScalarTailCanary&quot; keep=evidence END',
    `ghs_${'A'.repeat(20)}&bsol;_EscapedTokenCanary, keep=evidence END`,
    `ghs_${'A'.repeat(36)}&#92;&ZeroWidthSpace;&#95;EscapedTokenCanary, keep=evidence END`,
    'password=EarlierValueCanary,api\\_key = "EscapedNameCanary NameTailCanary", keep=evidence END',
    'password=EarlierValueCanary;"database\\_url" : "EscapedNameCanary NameTailCanary", keep=evidence END',
  ])('withholds encoded escape content on every publication surface: %s', (input) => {
    const payload = composeConsolidatedReview({
      ...baseline,
      repository: input,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title: input,
        body: input,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      for (const canary of [
        'ScalarHeadCanary',
        'ScalarTailCanary',
        'EscapedTokenCanary',
        'EarlierValueCanary',
        'EscapedNameCanary',
        'NameTailCanary',
      ])
        expect(rendered, input).not.toContain(canary);
      expect(rendered, input).toContain('keep=evidence END');
    }
  });

  it('withholds a token fragment cut inside a finding title', () => {
    const evidence = 'Ordinary evidence END ';
    const title =
      evidence +
      '<!--' +
      'X'.repeat(1970 - evidence.length) +
      '-->ghs_ABCDEFGHIJKLMNOPQRSTUVXYZabcdef';
    const payload = composeConsolidatedReview({
      ...baseline,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title,
        body: 'Ordinary evidence END',
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      expect(rendered).not.toContain('ghs_');
      expect(rendered).not.toContain('ABCDEFGHIJKLMNOPQR');
      expect(rendered).toContain('Ordinary evidence END');
    }
  });
});

describe('compound cutoff publication regressions (#1186)', () => {
  it.each([
    ['&bsol;', '&bsol;_PayloadCanary'],
    ['&bsol;&#9', '&bsol;&#95;PayloadCanary'],
    ['&bsol;&ZeroWidthSpace;', '&bsol;&ZeroWidthSpace;_PayloadCanary'],
    ['**', '**PayloadCanary**'],
    ['````', '````PayloadCanary````'],
    ['` ', '` PayloadCanary `'],
  ])('withholds a title token cut after %s on every surface', (retainedTail, fullTail) => {
    const evidence = 'Ordinary evidence END ';
    const retained = `ghs_${'A'.repeat(18)}${retainedTail}`;
    const comment = '<!--' + 'X'.repeat(1999 - evidence.length - retained.length - 7) + '-->';
    const title = `${evidence}${comment}ghs_${'A'.repeat(18)}${fullTail}`;
    const payload = composeConsolidatedReview({
      ...baseline,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title,
        body: evidence,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      expect(rendered).not.toContain('ghs_');
      expect(rendered).not.toContain('A'.repeat(18));
      expect(rendered).not.toContain('PayloadCanary');
      expect(rendered).toContain('Ordinary evidence END');
    }
  });
});

describe('normalization association publication regressions (#1186)', () => {
  it.each([
    'secret=&#x200b;&quot;PaddingHeadCanary PaddingTailCanary&quot; keep=evidence END',
    'password=EarlierValueCanary,"secret"=&Tab;"PaddingHeadCanary PaddingTailCanary" keep=evidence END',
    'secret=&nbsp;&apos;PaddingHeadCanary PaddingTailCanary&apos; keep=evidence END',
    'password=EarlierValueCanary,api&bsol;_key = "NameHeadCanary NameTailCanary", keep=evidence END',
    'password=EarlierValueCanary,api\\&#95;key = "NameHeadCanary NameTailCanary", keep=evidence END',
    'password=EarlierValueCanary,api&am&#112;;bsol;_key = "NameHeadCanary NameTailCanary", keep=evidence END',
    `ghs_${'A'.repeat(36)}**\u200b**LiteralPayloadCanary, keep=evidence END`,
    `ghs_${'A'.repeat(36)}\`\u00ad\`LiteralPayloadCanary, keep=evidence END`,
    `g&#104;s_${'A'.repeat(36)}**\u{f0000}**LiteralPayloadCanary, keep=evidence END`,
    `&#103;hs_${'A'.repeat(36)}\`\u034f\`LiteralPayloadCanary, keep=evidence END`,
  ])('withholds associated values across all public composition surfaces: %s', (input) => {
    const payload = composeConsolidatedReview({
      ...baseline,
      repository: input,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title: input,
        body: input,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      for (const canary of [
        'EarlierValueCanary',
        'PaddingHeadCanary',
        'PaddingTailCanary',
        'NameHeadCanary',
        'NameTailCanary',
        'LiteralPayloadCanary',
      ]) {
        expect(rendered, input).not.toContain(canary);
      }
      expect(rendered, input).toContain('keep=evidence END');
    }
  });
});

describe('composed normalization publication regressions (#1186)', () => {
  it.each([
    `ghs_${'A'.repeat(36)}\\\\_ComposedPayloadCanary, keep=evidence END`,
    `ghs_${'A'.repeat(36)}&bsol;&bsol;_ComposedPayloadCanary, keep=evidence END`,
    `ghs_${'A'.repeat(36)}&amp;bsol;_ComposedPayloadCanary, keep=evidence END`,
    `ghs_${'A'.repeat(36)}**&am&#112;;bsol;_ComposedPayloadCanary**, keep=evidence END`,
    `ghs_${'A'.repeat(36)}&fjlig;ComposedPayloadCanary, keep=evidence END`,
    `ghs_${'A'.repeat(36)}\`&amp;#x200b;ComposedPayloadCanary\`, keep=evidence END`,
    'secret=&amp;#x200b;&amp;quot;ComposedHeadCanary ComposedTailCanary&amp;quot; keep=evidence END',
    'password=EarlierValueCanary,secret=&am&#112;;quot;ComposedHeadCanary ComposedTailCanary&am&#112;;quot; keep=evidence END',
  ])('withholds composed units through every public surface: %s', (input) => {
    const payload = composeConsolidatedReview({
      ...baseline,
      repository: input,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title: input,
        body: input,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      for (const canary of [
        'EarlierValueCanary',
        'ComposedHeadCanary',
        'ComposedTailCanary',
        'ComposedPayloadCanary',
      ])
        expect(rendered, input).not.toContain(canary);
      expect(rendered, input).toContain('keep=evidence END');
    }
  });
});

describe('normalized header and composed-cut publication regressions (#1186)', () => {
  it.each([
    'password=FirstCanary,api&lowbar;key&#x200b; = "HeaderHeadCanary HeaderTailCanary", keep=evidence END',
    'password=FirstCanary,api&lowbar;key&Tab; = "HeaderHeadCanary HeaderTailCanary", keep=evidence END',
    'password=FirstCanary,&quot;se&#99;ret&quot; = "HeaderHeadCanary HeaderTailCanary", keep=evidence END',
    'password=FirstCanary,&quot;db/se&#99;ret&quot;&#x200b; = "HeaderHeadCanary HeaderTailCanary", keep=evidence END',
    'password=FirstCanary,api&#9&#x200b;5;key = "HeaderHeadCanary HeaderTailCanary", keep=evidence END',
    'secret=&ThickSpace;&quot;HeaderHeadCanary HeaderTailCanary&quot; keep=evidence END',
    'secret=&quo&#x200b;t;HeaderHeadCanary HeaderTailCanary&quo&#x200b;t; keep=evidence END',
  ])('withholds normalized headers across public composition surfaces: %s', (input) => {
    const payload = composeConsolidatedReview({
      ...baseline,
      repository: input,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title: input,
        body: input,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      for (const canary of ['FirstCanary', 'HeaderHeadCanary', 'HeaderTailCanary']) {
        expect(rendered, input).not.toContain(canary);
      }
      expect(rendered, input).toContain('keep=evidence END');
    }
  });

  it.each([
    ['&amp;', '&amp;bsol;_PayloadCanary'],
    ['&amp;bso', '&amp;bsol;_PayloadCanary'],
    ['&amp;#9', '&amp;#95;PayloadCanary'],
    ['&am&#112;', '&am&#112;;bsol;_PayloadCanary'],
    ['&am&#112;;bso', '&am&#112;;bsol;_PayloadCanary'],
    ['&bsol;&amp;#9', '&bsol;&amp;#95;PayloadCanary'],
    ['**&amp;bso', '**&amp;bsol;_PayloadCanary**'],
  ])('withholds title tokens cut inside composed unit %s', (partial, whole) => {
    const evidence = 'Ordinary evidence END ';
    const retained = `ghs_${'A'.repeat(18)}${partial}`;
    const comment = '<!--' + 'X'.repeat(1999 - evidence.length - retained.length - 7) + '-->';
    const title = `${evidence}${comment}ghs_${'A'.repeat(18)}${whole}`;
    const payload = composeConsolidatedReview({
      ...baseline,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title,
        body: evidence,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      expect(rendered).not.toContain('ghs_');
      expect(rendered).not.toContain('A'.repeat(18));
      expect(rendered).not.toContain('PayloadCanary');
      expect(rendered).toContain('Ordinary evidence END');
    }
  });
});

describe('short token preservation before removed publication tails (#1186)', () => {
  it.each([' '.repeat(20000), '\n\n[x]: /' + 'x'.repeat(20000)])(
    'retains a separated short token on all publication surfaces %#',
    (tail) => {
      const input = `ghs_ShortCanary${tail}`;
      const payload = composeConsolidatedReview({
        ...baseline,
        repository: input,
        policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
        findings: baseline.findings.map((finding) => ({
          ...finding,
          severity: 'high',
          evidenceLevel: 'static_tool',
          confidence: 1,
          title: input,
          body: input,
        })),
      });
      expect(payload.review.comments).toHaveLength(1);
      for (const text of [
        payload.review.body,
        payload.review.comments[0]!.body,
        payload.check.output.text ?? '',
      ]) {
        const rendered = renderedText(text);
        expect(rendered).toContain('ghs_ShortCanary');
        expect(rendered).not.toContain('REDACTED');
      }
    },
  );
});

describe('adjacent quoted scalar publication regressions (#1186)', () => {
  it.each([
    'password="EarlierValueCanary",se&#99;ret="HeaderHeadCanary HeaderTailCanary" keep=evidence END',
    '"password"="EarlierValueCanary";api&lowbar;key="HeaderHeadCanary HeaderTailCanary" keep=evidence END',
    "password='EarlierSecretCanary';se&amp;#99;ret='HeaderHeadCanary HeaderTailCanary' keep=evidence END",
    '"password"="EarlierValueCanary";secret="ScalarHeadCanary ScalarTailCanary&quot; keep=evidence END',
    'password="EarlierValueCanary",secret=&quot;ScalarHeadCanary ScalarTailCanary" keep=evidence END',
    "'password'='EarlierValueCanary';secret=&#x27;ScalarHeadCanary ScalarTailCanary' keep=evidence END",
  ])('withholds the full adjacent scalar on every public surface: %s', (input) => {
    const payload = composeConsolidatedReview({
      ...baseline,
      repository: input,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title: input,
        body: input,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      for (const canary of [
        'EarlierValueCanary',
        'EarlierSecretCanary',
        'HeaderHeadCanary',
        'HeaderTailCanary',
        'ScalarHeadCanary',
        'ScalarTailCanary',
      ]) {
        expect(rendered, input).not.toContain(canary);
      }
      expect(rendered, input).toContain('keep=evidence END');
    }
  });
});

describe('unfinished inner token entity publication regressions (#1186)', () => {
  it.each(['&am&', '&am&#', '&am&#1', '&am&#11', '&am&#112'])(
    'withholds a title token cut within inner entity %s',
    (partial) => {
      const evidence = 'Ordinary evidence END ';
      const retained = `ghs_${'A'.repeat(18)}${partial}`;
      const comment = '<!--' + 'X'.repeat(1999 - evidence.length - retained.length - 7) + '-->';
      const title = `${evidence}${comment}ghs_${'A'.repeat(18)}&am&#112;;bsol;_PayloadCanary`;
      const payload = composeConsolidatedReview({
        ...baseline,
        policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
        findings: baseline.findings.map((finding) => ({
          ...finding,
          severity: 'high',
          evidenceLevel: 'static_tool',
          confidence: 1,
          title,
          body: evidence,
        })),
      });
      expect(payload.review.comments).toHaveLength(1);
      for (const text of [
        payload.review.body,
        payload.review.comments[0]!.body,
        payload.check.output.text ?? '',
      ]) {
        const rendered = renderedText(text);
        expect(rendered).not.toContain('ghs_');
        expect(rendered).not.toContain('A'.repeat(18));
        expect(rendered).not.toContain('PayloadCanary');
        expect(rendered).toContain('Ordinary evidence END');
      }
    },
  );
});

describe('normalized ordinary material after scalar publication (#1186)', () => {
  it.each([
    [
      'se&#99;ret="PrivateHead PrivateTail&quot; keep=evidence END " OrdinaryEvidence prose "',
      'keep=evidence',
    ],
    [
      'secret=&quot;PrivateHead PrivateTail" keep=public END &quot; OrdinaryEvidence &quot;',
      'keep=public',
    ],
    [
      'se&#99;ret="PrivateHead PrivateTail&quot; keep\\_label="OrdinaryEvidence" END',
      'keep_label=',
    ],
    ['secret="PrivateHead PrivateTail&quot; keep\\-label="OrdinaryEvidence" END', 'keep-label='],
  ])('retains field identity on every public surface: %s', (input, field) => {
    const payload = composeConsolidatedReview({
      ...baseline,
      repository: input,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title: input,
        body: input,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      expect(rendered).not.toContain('PrivateHead');
      expect(rendered).not.toContain('PrivateTail');
      expect(rendered).toContain(field);
      expect(rendered).toContain('OrdinaryEvidence');
      expect(rendered).toContain('END');
    }
  });
});

describe('ordinary fields after mixed quote publication boundaries (#1186)', () => {
  it.each([
    'secret="ScalarHeadCanary ScalarTailCanary&quot; keep=public label="OrdinaryEvidence" END',
    'secret="ScalarHeadCanary ScalarTailCanary&quot; keep=public label=" OrdinaryEvidence " END',
    'secret=&quot;ScalarHeadCanary ScalarTailCanary" keep=public label=&quot; OrdinaryEvidence &quot; END',
    'secret="ScalarHeadCanary ScalarTailCanary&quot; k&#101;ep="OrdinaryEvidence" END',
    'secret="ScalarHeadCanary ScalarTailCanary&quot; keep=evidence END "OrdinaryEvidence prose"',
  ])('retains ordinary fields on all public composition surfaces: %s', (input) => {
    const payload = composeConsolidatedReview({
      ...baseline,
      repository: input,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title: input,
        body: input,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      expect(rendered).not.toContain('ScalarHeadCanary');
      expect(rendered).not.toContain('ScalarTailCanary');
      expect(rendered).toContain('keep=');
      expect(rendered).toContain('OrdinaryEvidence');
      expect(rendered).toContain('END');
    }
  });
});

describe('complete scalar and flat code publication boundaries (#1186)', () => {
  it.each([
    'secret="ScalarHeadCanary &quot; ScalarTailCanary" keep=evidence END',
    'secret="ScalarHeadCanary &#34; ScalarTailCanary" keep=evidence END',
    'secret="ScalarHeadCanary &#x22; ScalarTailCanary" keep=evidence END',
    "secret='ScalarHeadCanary &apos; ScalarTailCanary' keep=evidence END",
    'secret=&quot;ScalarHeadCanary " ScalarTailCanary&quot; keep=evidence END',
    'secret=&#34;ScalarHeadCanary &quot; ScalarTailCanary&#34; keep=evidence END',
  ])('withholds the entire quote envelope on all public surfaces: %s', (input) => {
    const payload = composeConsolidatedReview({
      ...baseline,
      repository: input,
      policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
      findings: baseline.findings.map((finding) => ({
        ...finding,
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        title: input,
        body: input,
      })),
    });
    expect(payload.review.comments).toHaveLength(1);
    for (const text of [
      payload.review.body,
      payload.review.comments[0]!.body,
      payload.check.output.text ?? '',
    ]) {
      const rendered = renderedText(text);
      expect(rendered, input).not.toContain('ScalarHeadCanary');
      expect(rendered, input).not.toContain('ScalarTailCanary');
      expect(rendered, input).toContain('keep=evidence END');
    }
  });

  it.each([1, 2, 4])(
    'preserves flat code text after literal backtick punctuation (%i)',
    (width) => {
      const outer = '`'.repeat(width);
      const input = `ghs_${'A'.repeat(36)}${outer}PayloadCanary${'`'.repeat(width + 1)}ordinary evidence${outer} keep=evidence END`;
      const payload = composeConsolidatedReview({
        ...baseline,
        repository: input,
        policy: { ...baseline.policy, values: { ...baseline.policy.values, maxInlineComments: 1 } },
        findings: baseline.findings.map((finding) => ({
          ...finding,
          severity: 'high',
          evidenceLevel: 'static_tool',
          confidence: 1,
          title: input,
          body: input,
        })),
      });
      expect(payload.review.comments).toHaveLength(1);
      for (const text of [
        payload.review.body,
        payload.review.comments[0]!.body,
        payload.check.output.text ?? '',
      ]) {
        const rendered = renderedText(text);
        expect(rendered).not.toContain('PayloadCanary');
        expect(rendered).not.toContain('A'.repeat(36));
        expect(rendered).toContain('ordinary evidence');
        expect(rendered).toContain('keep=evidence END');
      }
    },
  );
});
