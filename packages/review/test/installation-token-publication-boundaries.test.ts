import { Parser } from 'commonmark';
import { beforeAll, describe, expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview, type MockReviewResult } from '../src/index.js';
import { renderedText } from './support/publication-fuzz.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

let baseline: MockReviewResult;
beforeAll(async () => {
  baseline = await runMockReview({
    tenantId: 'tenant-token-boundaries',
    repository: 'CompleteTech-Review/sandbox',
    pullRequestNumber: 1202,
    headSha: 'a'.repeat(40),
    files: [{ path: 'src/eval.ts', content: 'export const run = (x: string) => eval(x);\n' }],
  });
}, 15_000);

const composeInline = (result: MockReviewResult) =>
  composeConsolidatedReview(result, syntheticDiffContext(result));

function publishedSurfaces(
  result: MockReviewResult,
  options: { includeSummary?: boolean } = {},
): Array<{ text: string; isSummary: boolean }> {
  const inlinePayload = composeInline({ ...result, repository: baseline.repository });
  expect(inlinePayload.review.comments).toHaveLength(1);
  // Also cover hostile unslashed repository strings via summary/check off-diff fallback.
  const hostileRepoPayload = composeConsolidatedReview(result);
  expect(hostileRepoPayload.review.comments).toEqual([]);
  const surfaces: Array<{ text: string; isSummary: boolean }> = [
    { text: inlinePayload.review.body, isSummary: false },
    { text: inlinePayload.review.comments[0]!.body, isSummary: false },
    { text: inlinePayload.check.output.text ?? '', isSummary: false },
    { text: hostileRepoPayload.review.body, isSummary: false },
    { text: hostileRepoPayload.check.output.text ?? '', isSummary: false },
  ];
  if (options.includeSummary) {
    surfaces.push(
      { text: inlinePayload.check.output.summary, isSummary: true },
      { text: hostileRepoPayload.check.output.summary, isSummary: true },
    );
  }
  return surfaces;
}

describe('isolated token regressions from deterministic publication adversaries', () => {
  it('retains token association across mixed encoding and internal formatting in publication', () => {
    const prefix = `ghs_${'A'.repeat(36)}`;
    for (const suffix of [
      '&#46;PublicationTailCanary',
      String.raw`\_PublicationTailCanary`,
      '**PublicationTailCanary**',
    ]) {
      const input = `${prefix}${suffix}, keep=evidence END`;
      for (const { text, isSummary } of publishedSurfaces(
        {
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
        },
        { includeSummary: true },
      )) {
        const rendered = renderedText(text);
        expect(rendered).not.toContain('PublicationTailCanary');
        expect(rendered).not.toContain('AAAA');
        if (!isSummary) {
          expect(rendered).toContain('keep=evidence END');
        }
      }
    }
  });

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
        for (const { text } of publishedSurfaces({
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
        })) {
          const rendered = renderedText(text);
          expect(rendered).not.toContain('PayloadCanary');
          expect(rendered).not.toContain('TrailingCanary');
          if (input.endsWith('keep=evidence')) expect(rendered).toContain('keep=evidence');
          if (input.includes('ordinary evidence')) expect(rendered).toContain('ordinary evidence');
        }
      }
    },
  );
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
        for (const { text } of publishedSurfaces({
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
        })) {
          const rendered = renderedText(text);
          expect(rendered, input).not.toContain('EntityPayloadCanary');
          expect(rendered, input).not.toContain('EntitySignatureCanary');
          expect(rendered, input).toContain('keep=evidence END');
        }
      }
    },
  );
});

describe('isolated token regressions from encoded escape publication regressions (#1186)', () => {
  it('withholds a token fragment cut inside a finding title', () => {
    const evidence = 'Ordinary evidence END ';
    const title =
      evidence +
      '<!--' +
      'X'.repeat(1970 - evidence.length) +
      '-->ghs_ABCDEFGHIJKLMNOPQRSTUVXYZabcdef';
    const payload = composeInline({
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
    const payload = composeInline({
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

describe('isolated token regressions from normalized header and composed-cut publication regressions (#1186)', () => {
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
    const payload = composeInline({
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
      for (const { text } of publishedSurfaces({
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
      })) {
        const rendered = renderedText(text);
        expect(rendered).toContain('ghs_ShortCanary');
        expect(rendered).not.toContain('REDACTED');
      }
    },
  );
});

describe('unfinished inner token entity publication regressions (#1186)', () => {
  it.each(['&am&', '&am&#', '&am&#1', '&am&#11', '&am&#112'])(
    'withholds a title token cut within inner entity %s',
    (partial) => {
      const evidence = 'Ordinary evidence END ';
      const retained = `ghs_${'A'.repeat(18)}${partial}`;
      const comment = '<!--' + 'X'.repeat(1999 - evidence.length - retained.length - 7) + '-->';
      const title = `${evidence}${comment}ghs_${'A'.repeat(18)}&am&#112;;bsol;_PayloadCanary`;
      const payload = composeInline({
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

describe('isolated token regressions from complete scalar and flat code publication boundaries (#1186)', () => {
  it.each([1, 2, 4])(
    'preserves flat code text after literal backtick punctuation (%i)',
    (width) => {
      const outer = '`'.repeat(width);
      const input = `ghs_${'A'.repeat(36)}${outer}PayloadCanary${'`'.repeat(width + 1)}ordinary evidence${outer} keep=evidence END`;
      for (const { text } of publishedSurfaces({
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
      })) {
        const rendered = renderedText(text);
        expect(rendered).not.toContain('PayloadCanary');
        expect(rendered).not.toContain('A'.repeat(36));
        expect(rendered).toContain('ordinary evidence');
        expect(rendered).toContain('keep=evidence END');
      }
    },
  );
});

describe('padded enclosing code spans on actual publication surfaces (#1202 review)', () => {
  const token = `ghs_${'A'.repeat(24)}`;
  const cases = [1, 2, 4, 20].flatMap((width) =>
    (width < 3 ? [' ', '\n'] : [' ']).map((pad) => [width, pad] as const),
  );

  it.each([1, 2, 4])('does not borrow a complete opener from a prior block (%i)', (width) => {
    const ticks = '`'.repeat(width);
    for (const boundary of ['\n# ', '\n- ', '\n> ', '\n---\n']) {
      const input = `Earlier ${ticks} stuff${boundary}${ticks} ${token} ${ticks}BlockTailCanary, keep=evidence`;
      const payload = composeInline({
        ...baseline,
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
        expect(rendered, input).not.toContain('BlockTailCanary');
        expect(rendered).not.toContain('AAAA');
        expect(rendered).toContain('keep=evidence');
      }
    }
  });

  it.each([1, 2])('withholds tails after container continuation padding (%i)', (width) => {
    const ticks = '`'.repeat(width);
    for (const [first, continuation] of [
      ['> ', '> '],
      ['- ', '  '],
    ]) {
      const input = `${first}${ticks} ${token}\n${continuation}${ticks}ContainerTailCanary, keep=evidence`;
      const payload = composeInline({
        ...baseline,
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
        expect(rendered, input).not.toContain('ContainerTailCanary');
        expect(rendered).not.toContain('AAAA');
        expect(rendered).toContain('keep=evidence');
      }
    }
  });

  it.each(cases)(
    'withholds the adjacent tail and preserves earlier code (%i, %j)',
    (width, pad) => {
      const ticks = '`'.repeat(width);
      for (const earlier of [
        '',
        'earlier evidence ',
        ' earlier evidence  ',
        `${token}, earlier `,
      ]) {
        const input = `Before ${ticks}${pad}${earlier}${token}${pad}${ticks}PayloadCanary, keep=evidence END`;
        // Confirm these are real inline code spans, rather than fenced code blocks.
        const walker = new Parser().parse(input).walker();
        const code: string[] = [];
        let event;
        while ((event = walker.next())) {
          if (event.entering && event.node.type === 'code') code.push(event.node.literal ?? '');
          expect(event.node.type).not.toBe('code_block');
        }
        // CommonMark removes continuation-line indentation before inline parsing.
        const parsedEarlier = pad === '\n' ? earlier.trimStart() : earlier;
        expect(code).toEqual([`${parsedEarlier}${token}`]);
        for (const { text, isSummary } of publishedSurfaces(
          {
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
          },
          { includeSummary: true },
        )) {
          const rendered = renderedText(text);
          expect(rendered).not.toContain('PayloadCanary');
          expect(rendered).not.toContain('AAAA');
          if (!isSummary) {
            expect(rendered).toContain(
              `Before ${earlier.replace(token, '[REDACTED]')}[REDACTED], keep=evidence END`,
            );
          }
        }
      }
    },
  );
});

describe('actual title cuts inside padded enclosing code closers (#1202 review)', () => {
  const cases = [1, 2, 4, 20].flatMap((width) =>
    (width < 3 ? [' ', '\n'] : [' ']).flatMap((pad) =>
      ['raw', 'pre-bound'].map((bound) => [width, pad, bound] as const),
    ),
  );

  it.each(cases)('withholds a title at the %s / %j / %s cut', (width, pad, bound) => {
    const ticks = '`'.repeat(width);
    for (let split = 0; split < width; split++) {
      const retained = `Before ${ticks}${pad}ghs_AAAAA${pad}${ticks.slice(0, split)}`;
      const continuation = `${ticks.slice(split)}TailCanaryMoreThanTwentyChars, END`;
      // Titles use maxLength 500: a 2,000-unit raw limit and 4,000-unit first slice.
      const title =
        bound === 'raw'
          ? `x<!--${'X'.repeat(1999 - retained.length - 8)}-->${retained}${continuation}`
          : `x ${'\u200b'.repeat(4000 - retained.length - 2)}${retained}${continuation}`;
      const payload = composeInline({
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
        expect(rendered, `${bound}/${width}/${JSON.stringify(pad)}/${split}`).not.toContain(
          'AAAAA',
        );
        expect(rendered).not.toContain('ghs_');
        expect(rendered).toContain('REDACTED');
        expect(rendered).toContain('Before');
      }
    }
  });
});

describe('title cutoff pairing and block provenance (#1202 review)', () => {
  it.each([
    ['raw', 'clipped'],
    ['pre-bound', 'clipped'],
    ['raw', 'separated'],
    ['pre-bound', 'separated'],
  ])('retains correct provenance at the %s / %s title cut', (bound, kind) => {
    const cases =
      kind === 'clipped'
        ? [2, 4, 20].map((width) => ({
            retained: `Before \`incidental ${'`'.repeat(width)} ghs_ShortCanary \``,
            continuation: `${'`'.repeat(width - 1)}PayloadCanary`,
          }))
        : [
            'Before ` earlier\n# Heading\nghs_ShortCanary ',
            'Before ` earlier\n- ghs_ShortCanary ',
          ].map((retained) => ({ retained, continuation: 'ordinary evidence END' }));
    for (const { retained, continuation } of cases) {
      const title =
        bound === 'raw'
          ? `x<!--${'X'.repeat(1999 - retained.length - 8)}-->${retained}${continuation}`
          : `x ${'\u200b'.repeat(4000 - retained.length - 2)}${retained}${continuation}`;
      const payload = composeInline({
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
        if (kind === 'clipped') {
          expect(rendered, retained).not.toContain('ShortCanary');
          expect(rendered).toContain('REDACTED');
        } else expect(rendered, retained).toContain('ghs_ShortCanary');
        expect(rendered).toContain('Before');
      }
    }
  });
});
