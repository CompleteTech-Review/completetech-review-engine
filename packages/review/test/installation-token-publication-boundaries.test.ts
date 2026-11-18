import { beforeAll, describe, expect, it } from 'vitest';
import { composeConsolidatedReview, runMockReview, type MockReviewResult } from '../src/index.js';
import { renderedText } from './support/publication-fuzz.js';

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

describe('isolated token regressions from deterministic publication adversaries', () => {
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

describe('isolated token regressions from encoded escape publication regressions (#1186)', () => {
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

describe('isolated token regressions from complete scalar and flat code publication boundaries (#1186)', () => {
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

describe('exact scalar source envelopes on public publication surfaces (#1203)', () => {
  it.each([
    'secret="HeadCanary &quot; keep=TailCanary words " public " evidence " END "',
    'secret="HeadCanary &quot; keep=TailCanary words" public " evidence " END',
    'secret="HeadCanary &quot; keep=TailCanary words " public " evidence " END',
    'secret=&quot;HeadCanary " keep=TailCanary words&quot; public &quot; evidence &quot; END',
  ])('withholds the whole credential before later paired prose: %s', (input) => {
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
      expect(rendered).not.toContain('HeadCanary');
      expect(rendered).not.toContain('TailCanary');
      expect(rendered).toContain('public');
      expect(rendered).toContain('evidence');
      expect(rendered).toContain('END');
    }
  });
});
