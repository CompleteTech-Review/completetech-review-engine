import { describe, expect, it, vi } from 'vitest';
import { HtmlRenderer, Parser } from 'commonmark';
import type { PlannerScopeReadInput, RetainedPlannerScope } from '@ctr/db';
import { downloadSealedScopeMarkdown } from '../src/sealed-scope-markdown.js';

const input: PlannerScopeReadInput = {
  tenantId: 'tenant',
  repositoryId: 'repository',
  sessionId: 'session',
  version: 2,
};
const approval = {
  ...input,
  approved: true as const,
  draftId: 'draft',
  contentHash: 'a'.repeat(64),
};
const retained: RetainedPlannerScope = {
  draftId: 'draft',
  sessionId: 'session',
  version: 2,
  contentHash: 'a'.repeat(64),
  scope: {
    interview_id: 'interview',
    summary: 'Résumé\n<script>alert(1)</script> [link](https://evil.test)',
    requirements: [
      { key: 'R2', description: 'second', source: 'source 2', status: 'proposed' },
      { key: 'R1', description: 'first', source: 'source 1', status: 'decided' },
    ],
    recommendations: [{ key: 'A', specialist_id: '専門家', body: 'Use *care*' }],
    verifier_checks: [{ key: 'V', verifier: 'Verifier', result: 'pass' }],
  },
};

describe('sealed scope Markdown download', () => {
  it('renders the approved scope in stable order and escapes untrusted content', async () => {
    const reader = vi.fn().mockResolvedValue(retained);
    const result = await downloadSealedScopeMarkdown(reader, input, approval);
    expect(reader).toHaveBeenCalledWith(input);
    expect(result?.filename).toBe('scope-v2.md');
    expect(result?.content).toContain(
      'Résumé&#10;&lt;script&gt;alert\\(1\\)&lt;/script&gt; \\[link\\]\\(https\\://evil\\.test\\)',
    );
    expect(result?.content).toContain('専門家');
    expect(result?.content).toContain('Use \\*care\\*');
    expect(result?.content).toContain('source 1');
    expect(result?.content).toContain('decided');
    expect(result?.content).toContain('Verifier');
    expect(result?.content.indexOf('R1')).toBeLessThan(result!.content.indexOf('R2'));
    expect(result?.content).toBe(
      (await downloadSealedScopeMarkdown(reader, input, approval))?.content,
    );
  });

  it('includes every projection field in the expected Markdown', async () => {
    const result = await downloadSealedScopeMarkdown(async () => retained, input, approval);
    expect(result?.content).toBe(
      [
        '# Scope',
        '',
        'Interview ID: interview',
        '',
        '## Summary',
        '',
        'Résumé&#10;&lt;script&gt;alert\\(1\\)&lt;/script&gt; \\[link\\]\\(https\\://evil\\.test\\)',
        '',
        '## Requirements',
        '',
        '- **R1**',
        '  - **Description:** first',
        '  - **Status:** decided',
        '  - **Source:** source 1',
        '- **R2**',
        '  - **Description:** second',
        '  - **Status:** proposed',
        '  - **Source:** source 2',
        '',
        '## Recommendations',
        '',
        '- **A**',
        '  - **Body:** Use \\*care\\*',
        '  - **Specialist:** 専門家',
        '',
        '## Verifier checks',
        '',
        '- **V**',
        '  - **Result:** pass',
        '  - **Verifier:** Verifier',
        '',
      ].join('\n'),
    );
  });

  it('renders unambiguous labeled fields when values contain field labels', async () => {
    const scopes = [
      {
        ...retained.scope,
        requirements: [
          {
            key: 'R',
            description: 'Ship',
            status: 'proposed' as const,
            source: 'team; status: decided; source: lead',
          },
        ],
        recommendations: [{ key: 'A', body: 'Use it', specialist_id: 'team; specialist: lead' }],
        verifier_checks: [{ key: 'V', result: 'pass', verifier: 'team; verifier: lead' }],
      },
      {
        ...retained.scope,
        requirements: [
          {
            key: 'R',
            description: 'Ship; status: proposed; source: team',
            status: 'decided' as const,
            source: 'lead',
          },
        ],
        recommendations: [{ key: 'A', body: 'Use it; specialist: team', specialist_id: 'lead' }],
        verifier_checks: [{ key: 'V', result: 'pass; verifier: team', verifier: 'lead' }],
      },
    ];
    const html = await Promise.all(
      scopes.map(async (scope) => {
        const result = await downloadSealedScopeMarkdown(
          async () => ({ ...retained, scope }),
          input,
          approval,
        );
        return new HtmlRenderer().render(new Parser().parse(result!.content));
      }),
    );
    expect(html[0]).toContain('<li><strong>Status:</strong> proposed</li>');
    expect(html[1]).toContain('<li><strong>Status:</strong> decided</li>');
    expect(html[0]).toContain(
      '<li><strong>Source:</strong> team; status: decided; source: lead</li>',
    );
    expect(html[1]).toContain('<li><strong>Source:</strong> lead</li>');
    expect(html[0]).toContain('<li><strong>Specialist:</strong> team; specialist: lead</li>');
    expect(html[1]).toContain('<li><strong>Specialist:</strong> lead</li>');
    expect(html[0]).toContain('<li><strong>Verifier:</strong> team; verifier: lead</li>');
    expect(html[1]).toContain('<li><strong>Verifier:</strong> lead</li>');
    expect(html[0]).not.toBe(html[1]);
  });

  it('keeps specialist and verifier identities distinct in rendered HTML', async () => {
    const names = ['security', 'security ', 'sec\u200burity', 'security[U+0020]'];
    const scope = {
      ...retained.scope,
      recommendations: names.map((specialist_id, i) => ({
        key: 'A' + i,
        specialist_id,
        body: 'Use it',
      })),
      verifier_checks: names.map((verifier, i) => ({ key: 'V' + i, verifier, result: 'pass' })),
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    for (const field of ['Specialist', 'Verifier']) {
      for (const name of [
        'security',
        'security[U+0020]',
        'sec[U+200B]urity',
        'security[U++0020]',
      ]) {
        expect(html).toContain('<li><strong>' + field + ':</strong> ' + name + '</li>');
      }
    }
  });

  it('shows default-ignorable characters consistently in keys and prose', async () => {
    const scope = {
      ...retained.scope,
      summary: 'Literal [U+200B] and hidden \u00ad\u200d\u{e0100}',
      requirements: [
        { key: 'R1', description: 'first', source: 'team', status: 'decided' as const },
        { key: 'R\u200b1', description: 'second', source: 'team', status: 'proposed' as const },
      ],
      verifier_checks: [{ key: 'V', verifier: 'Verifier', result: 'R1 FAIL, R\u200b1 PASS' }],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    expect(html).toContain('<strong>R1</strong>');
    expect(html).toContain('<strong>R[U+200B]1</strong>');
    expect(html).toContain('<li><strong>Result:</strong> R1 FAIL, R[U+200B]1 PASS</li>');
    expect(html).toContain('<p>Literal [U++200B] and hidden [U+00AD][U+200D][U+E0100]</p>');
  });

  it('renders ambiguous key references in verifier results with the list labels', async () => {
    const scope = {
      ...retained.scope,
      requirements: [
        { key: 'R A', description: 'one', source: 'team', status: 'decided' as const },
        { key: 'R  A', description: 'two', source: 'team', status: 'proposed' as const },
        { key: 'Café', description: 'three', source: 'team', status: 'decided' as const },
        { key: 'Cafe\u0301', description: 'four', source: 'team', status: 'proposed' as const },
      ],
      verifier_checks: [
        {
          key: 'V',
          verifier: 'Verifier',
          result: 'R A FAIL, R  A PASS; Café FAIL, Cafe\u0301 PASS',
        },
      ],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    expect(html).toContain('<strong>R A</strong>');
    expect(html).toContain('<strong>R[U+0020][U+0020]A</strong>');
    expect(html).toContain('<strong>Café</strong>');
    expect(html).toContain('<strong>[U+0043][U+0061][U+0066][U+0065][U+0301]</strong>');
    expect(html).toContain(
      '<li><strong>Result:</strong> R A FAIL, R[U+0020][U+0020]A PASS; Café FAIL, [U+0043][U+0061][U+0066][U+0065][U+0301] PASS</li>',
    );
  });

  it('prefers longer references even when a shorter key starts earlier', async () => {
    const scope = {
      ...retained.scope,
      requirements: ['R A1', 'R  A1'].map((key) => ({
        ...retained.scope.requirements[0]!,
        key,
      })),
      verifier_checks: [{ key: 'V:R', verifier: 'Verifier', result: 'V:R A1 FAIL, V:R  A1 PASS' }],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    expect(html).toContain(
      '<li><strong>Result:</strong> V:R A1 FAIL, V:R[U+0020][U+0020]A1 PASS</li>',
    );
  });

  it('preserves complete whitespace runs across overlapping key matches', async () => {
    const scope = {
      ...retained.scope,
      requirements: ['R A', 'R  A', 'R   A', 'R \t A', ' A PASS'].map((key) => ({
        ...retained.scope.requirements[0]!,
        key,
      })),
      verifier_checks: [
        { key: 'V', verifier: 'Verifier', result: 'R A FAIL, R  A PASS, R   A PASS, R \t A PASS' },
      ],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    expect(html).toContain('<strong>R[U+0020][U+0020]A</strong>');
    expect(html).toContain('<strong>R[U+0020][U+0020][U+0020]A</strong>');
    expect(html).toContain('<strong>R[U+0020][U+0009][U+0020]A</strong>');
    expect(html).toContain(
      '<li><strong>Result:</strong> R A FAIL, R[U+0020][U+0020]A PASS, R[U+0020][U+0020][U+0020]A PASS, R[U+0020][U+0009][U+0020]A PASS</li>',
    );
  });

  it.each([
    {
      name: 'spaces before a longer match',
      keys: ['R A', 'R  A', 'A PASS'],
      result: 'R A FAIL, R  A PASS',
      expected: 'R A FAIL, R[U+0020][U+0020]A PASS',
    },
    {
      name: 'a decomposed accent after a longer match',
      keys: ['Café', 'Cafe\u0301', 'V:Cafe'],
      result: 'Café FAIL, V:Cafe\u0301 PASS',
      expected: 'Café FAIL, V:Cafe[U+0301] PASS',
    },
    {
      name: 'a non-NFC prefix before a longer match',
      keys: ['Cafe\u0301X', 'X SUCCEEDED'],
      result: 'Cafe\u0301X SUCCEEDED',
      expected: '[U+0043][U+0061][U+0066][U+0065][U+0301]X SUCCEEDED',
    },
    {
      name: 'a shorter non-NFC match sharing the rejected match start',
      keys: ['e\u0301', 'e\u0301X', 'X PASS'],
      result: 'e\u0301X PASS',
      expected: '[U+0065][U+0301]X PASS',
    },
    {
      name: 'spaces before a supplementary variation selector',
      keys: ['\u{E0100}A PASS'],
      result: 'R  \u{E0100}A PASS',
      expected: 'R[U+0020][U+0020][U+E0100]A PASS',
    },
    {
      name: 'spaces after a supplementary variation selector',
      keys: ['PASS A\u{E0100}'],
      result: 'PASS A\u{E0100}  R',
      expected: 'PASS A[U+E0100][U+0020][U+0020]R',
    },
  ])('preserves $name in verifier results', async ({ keys, result, expected }) => {
    const scope = {
      ...retained.scope,
      requirements: keys.map((key) => ({ ...retained.scope.requirements[0]!, key })),
      recommendations: [],
      verifier_checks: [{ key: 'V', verifier: 'Verifier', result }],
    };
    const download = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(download!.content));
    expect(html).toContain(`<li><strong>Result:</strong> ${expected}</li>`);
  });

  it('keeps literal label prefixes escaped when keys overlap them', async () => {
    const scope = {
      ...retained.scope,
      requirements: [{ key: 'U', description: 'one', source: 'team', status: 'decided' as const }],
      recommendations: [],
      verifier_checks: [{ key: 'V', verifier: 'Verifier', result: '[U+200B] U PASS' }],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    expect(html).toContain('<li><strong>Result:</strong> [U++200B] U PASS</li>');
  });

  it('labels terminal controls in prose while preserving tabs and encoded line breaks', async () => {
    const scope = {
      ...retained.scope,
      summary: '\tStart\tEnd\r\n\u001b\u007f\u0085\u009f',
      verifier_checks: [{ key: 'V', verifier: 'Verifier', result: 'FAIL\b\b\b\bPASS' }],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    expect(result!.content).toContain('**Result:** FAIL[U+0008][U+0008][U+0008][U+0008]PASS');
    expect(result!.content).not.toContain('\b');
    expect(result!.content).toContain('&#9;Start\tEnd&#13;&#10;[U+001B][U+007F][U+0085][U+009F]');
  });

  it('makes directional controls visible in every untrusted field', async () => {
    const controls = '\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069';
    const scope = {
      ...retained.scope,
      interview_id: `id${controls} <&`,
      requirements: [
        { key: 'R', description: `مرحبا${controls}`, status: 'decided' as const, source: 'source' },
      ],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const labels =
      '[U+061C][U+200E][U+200F][U+202A][U+202B][U+202C][U+202D][U+202E][U+2066][U+2067][U+2068][U+2069]';
    expect(result?.content).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
    expect(result?.content).toContain(`id${labels} &lt;&amp;`);
    expect(result?.content).toContain(
      `مرحبا${labels}\n  - **Status:** decided\n  - **Source:** source`,
    );
  });

  it('distinguishes directional controls from literal labels in rendered keys', async () => {
    const scope = {
      ...retained.scope,
      requirements: [
        { key: 'R\u202e', description: 'first', source: 'team', status: 'decided' as const },
        { key: 'R[U+202E]', description: 'second', source: 'team', status: 'proposed' as const },
      ],
      summary: '[U++202E][U+061C]\u061c',
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    expect(html).toContain('<strong>R[U+202E]</strong>');
    expect(html).toContain('<strong>R[U++202E]</strong>');
    expect(html).toContain('<p>[U+++202E][U++061C][U+061C]</p>');
  });

  it('shows invisible key characters even inside a literal Unicode label', async () => {
    const scope = {
      ...retained.scope,
      requirements: [
        { ...retained.scope.requirements[0]!, key: 'R1' },
        { ...retained.scope.requirements[1]!, key: 'R\u200b1' },
        { ...retained.scope.requirements[0]!, key: 'R\u202e' },
        { ...retained.scope.requirements[1]!, key: 'R[U\u200b+202E]' },
      ],
      recommendations: [{ ...retained.scope.recommendations[0]!, key: 'A\u00ad\u200d' }],
      verifier_checks: [{ ...retained.scope.verifier_checks[0]!, key: 'V\u{e0100}\u001f' }],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    expect(result!.content).not.toMatch(/\p{Default_Ignorable_Code_Point}/u);
    expect(html).not.toContain('\u200b');
    expect(html).toContain('<strong>R1</strong>');
    expect(html).toContain('<strong>R[U+200B]1</strong>');
    expect(html).toContain('<strong>R[U+202E]</strong>');
    expect(html).toContain('<strong>R[U[U+200B]+202E]</strong>');
    expect(html).toContain('<strong>A[U+00AD][U+200D]</strong>');
    expect(html).toContain('<strong>V[U+E0100][U+001F]</strong>');
  });

  it('distinguishes canonically equivalent keys and their statuses in rendered HTML', async () => {
    const scope = {
      ...retained.scope,
      requirements: [
        { key: 'Café', description: 'same', source: 'team', status: 'decided' as const },
        { key: 'Cafe\u0301', description: 'same', source: 'team', status: 'proposed' as const },
      ],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    expect(html).toContain(
      '<strong>Café</strong>\n<ul>\n<li><strong>Description:</strong> same</li>\n<li><strong>Status:</strong> decided</li>',
    );
    expect(html).toContain(
      '<strong>[U+0043][U+0061][U+0066][U+0065][U+0301]</strong>\n<ul>\n<li><strong>Description:</strong> same</li>\n<li><strong>Status:</strong> proposed</li>',
    );
  });

  it('keeps keys distinct when HTML layout would collapse whitespace', async () => {
    const scope = {
      ...retained.scope,
      requirements: [
        { ...retained.scope.requirements[0]!, key: ' R1' },
        { ...retained.scope.requirements[1]!, key: 'R1' },
        { ...retained.scope.requirements[0]!, key: '[U+0020]R1' },
      ],
      recommendations: ['R A', 'R  A', 'R A '].map((key) => ({
        ...retained.scope.recommendations[0]!,
        key,
      })),
      verifier_checks: [{ ...retained.scope.verifier_checks[0]!, key: '\tV\r\nX\tY' }],
    };
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope }),
      input,
      approval,
    );
    const html = new HtmlRenderer().render(new Parser().parse(result!.content));
    expect(html).toContain(
      '<strong>[U+0020]R1</strong>\n<ul>\n<li><strong>Description:</strong> second</li>\n<li><strong>Status:</strong> proposed</li>',
    );
    expect(html).toContain(
      '<strong>R1</strong>\n<ul>\n<li><strong>Description:</strong> first</li>\n<li><strong>Status:</strong> decided</li>',
    );
    expect(html).toContain('<strong>[U++0020]R1</strong>');
    expect(html).toContain('<strong>R A</strong>');
    expect(html).toContain('<strong>R[U+0020][U+0020]A</strong>');
    expect(html).toContain('<strong>R A[U+0020]</strong>');
    expect(html).toContain('<strong>[U+0009]V[U+000D][U+000A]X[U+0009]Y</strong>');
  });

  it('renders leading spaces and tabs in a summary as paragraph text', async () => {
    for (const summary of ['    A & B *yes*', '\tA & B *yes*', ' \t A & B *yes*']) {
      const result = await downloadSealedScopeMarkdown(
        async () => ({ ...retained, scope: { ...retained.scope, summary } }),
        input,
        approval,
      );
      const html = new HtmlRenderer().render(new Parser().parse(result!.content));
      expect(html).toContain(`<p>${summary.replaceAll('&', '&amp;')}</p>`);
      expect(html).not.toContain('<pre>');
    }
  });

  it('does not truncate large content', async () => {
    const summary = '界'.repeat(200_000);
    const result = await downloadSealedScopeMarkdown(
      async () => ({ ...retained, scope: { ...retained.scope, summary } }),
      input,
      approval,
    );
    expect(result?.content).toContain(summary);
  });

  it('refuses missing seals and mismatched retained versions, identities and hashes', async () => {
    for (const value of [
      null,
      { ...retained, draftId: 'other' },
      { ...retained, version: 3 },
      { ...retained, sessionId: 'other' },
      { ...retained, contentHash: 'b'.repeat(64) },
    ]) {
      expect(await downloadSealedScopeMarkdown(async () => value, input, approval)).toBeNull();
    }
  });

  it('rejects absent or mismatched approval before reading', async () => {
    const reader = vi.fn().mockResolvedValue(retained);
    for (const binding of [
      null,
      { ...approval, approved: false },
      { ...approval, tenantId: 'other' },
      { ...approval, repositoryId: 'other' },
      { ...approval, sessionId: 'other' },
      { ...approval, version: 3 },
      { ...approval, draftId: '' },
      { ...approval, contentHash: 'invalid' },
    ]) {
      expect(
        await downloadSealedScopeMarkdown(reader, input, binding as typeof approval),
      ).toBeNull();
    }
    expect(reader).not.toHaveBeenCalled();
  });

  it('captures input and approval before an asynchronous read and propagates failures', async () => {
    const mutableInput = { ...input };
    const mutableApproval = { ...approval };
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reader = vi.fn(async () => {
      await wait;
      return retained;
    });
    const pending = downloadSealedScopeMarkdown(reader, mutableInput, mutableApproval);
    mutableInput.version = 3;
    mutableApproval.draftId = 'other';
    release();
    expect(await pending).not.toBeNull();
    expect(reader).toHaveBeenCalledWith(input);
    await expect(
      downloadSealedScopeMarkdown(
        async () => {
          throw new Error('offline');
        },
        input,
        approval,
      ),
    ).rejects.toThrow('offline');
  });
});
