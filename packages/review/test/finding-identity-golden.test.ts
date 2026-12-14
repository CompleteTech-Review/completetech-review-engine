import { describe, expect, it } from 'vitest';
import { extractAnchors } from '../src/fingerprint-anchor.js';
import {
  FixtureReviewGateway,
  MockProviderAdapter,
  runMockReview,
  type ReviewFindingSpecs,
} from '../src/index.js';

const path = 'examples/garden/banner.ts';
const firstHead = 'a'.repeat(40);
const nextHead = 'b'.repeat(40);
const caption = "export function caption() { return 'Daily bloom'; }";
const banner = [caption, 'export function banner() {', '  return `Iris', 'Dahlia`;', '}', ''].join(
  '\n',
);
const movedBanner = [
  '// Seasonal garden copy',
  '',
  caption,
  'export function banner() {',
  '    return   `Iris',
  'Dahlia` ;',
  '}',
  '',
].join('\r\n');

const bannerFinding = {
  file: path,
  rule: 'copy/banner-text',
  title: 'Check banner wording',
  body: 'Follow the garden display copy guide.',
  confidence: 0.8,
  severity: 'info',
  source: 'static_tool',
} as const;

// Fixed SHA-256/128 vector for the v2 tuple with scope ["263:banner"]
// and node ["return", [15, "`Iris\nDahlia`"]] under TypeScript 5.9.3 ast-v1.
const bannerFingerprint = 'f3318a32d8304c5500b2ac9f87327126';

function fixtureGateway(findings: ReviewFindingSpecs['findings']): FixtureReviewGateway {
  return new FixtureReviewGateway(
    new MockProviderAdapter({
      respond: () => ({
        outcome: 'success',
        text: JSON.stringify({ findings }),
        usage: { inputTokens: 12, outputTokens: 8 },
      }),
    }),
  );
}

describe('fictional finding identity goldens', () => {
  it.each([
    {
      name: 'LF source',
      content: banner,
      line: 3,
      headSha: firstHead,
      fingerprint: bannerFingerprint,
    },
    {
      name: 'moved and reformatted CRLF source',
      content: movedBanner,
      line: 5,
      headSha: nextHead,
      fingerprint: bannerFingerprint,
    },
    {
      name: 'changed literal',
      content: banner.replace('Dahlia', 'Tulip'),
      line: 3,
      headSha: 'c'.repeat(40),
      fingerprint: '659ca9d3b32172713f7874b2efa18c53',
    },
    {
      name: 'escaped newline spelling',
      content: banner.replace('Iris\nDahlia', String.raw`Iris\nDahlia`),
      line: 3,
      headSha: 'd'.repeat(40),
      fingerprint: '107f4e88fbb78b14abe23b4b5fe6e411',
    },
  ])(
    'normalizes $name to the expected finding and fingerprint',
    async (fixture) => {
      const { content, line, headSha, fingerprint } = fixture;
      const result = await runMockReview(
        {
          tenantId: 'fictional-garden',
          repository: 'fictional/garden',
          pullRequestNumber: 7,
          headSha,
          files: [{ path, content }],
        },
        fixtureGateway([{ ...bannerFinding, line }]),
      );

      expect(result.fingerprintIdentity).toStrictEqual({
        algorithm: 'ctr-finding/v2',
        anchorCodec: 'typescript-5.9.3/ast-v1',
      });
      expect(result.findings).toStrictEqual([
        {
          id: fingerprint,
          fingerprint,
          agentId: 'mock-reviewer',
          file: path,
          line,
          headSha,
          title: bannerFinding.title,
          body: bannerFinding.body,
          confidence: 0.8,
          severity: 'info',
          evidenceLevel: 'model_inferred',
          status: 'open',
        },
      ]);
    },
    10_000,
  );

  it('anchors a continuation column to the start of its multiline statement', async () => {
    const anchors = await extractAnchors(
      [{ path, content: movedBanner }],
      [{ file: path, rule: bannerFinding.rule, line: 6, column: 1 }],
    );

    expect(anchors).toStrictEqual([
      {
        line: 5,
        anchor: JSON.stringify(['["263:banner"]', '["return",[15,"`Iris\\nDahlia`"]]']),
        discriminator: 'null',
      },
    ]);
  }, 10_000);

  it('selects distinct same-line statements by their UTF-16 columns', async () => {
    const request = {
      headSha: firstHead,
      files: [
        {
          path,
          content:
            "declare function display(text: string): void;\r\ndisplay('🌼');display('Dusk');\r\n",
        },
      ],
    };
    const finding = { ...bannerFinding, line: 2 };
    // The flower occupies two UTF-16 code units, so the second call starts at column 15.
    const gateway = fixtureGateway([
      { ...finding, column: 1 },
      { ...finding, column: 15 },
    ]);

    const { findings } = await gateway.complete(request);
    expect(findings.map(({ fingerprint, line }) => ({ fingerprint, line }))).toStrictEqual([
      { fingerprint: 'abe07b2262b8f53553af157fc708fc3d', line: 2 },
      { fingerprint: '76dcf2a52009d5c027b2d51f46d9f198', line: 2 },
    ]);
    await expect(fixtureGateway([finding]).complete(request)).rejects.toMatchObject({
      code: 'UNANCHORABLE',
    });
  }, 15_000);

  it.each([
    { name: 'legacy line-one shape', location: { line: 1 }, headSha: firstHead, content: banner },
    {
      name: 'explicit file scope',
      location: { scope: 'file' } as const,
      headSha: nextHead,
      content: movedBanner,
    },
  ])(
    'normalizes $name to the same file fingerprint without a line',
    async (fixture) => {
      const { location, headSha, content } = fixture;
      const gateway = fixtureGateway([
        {
          ...bannerFinding,
          ...location,
          rule: 'tests/missing',
          title: 'Add a banner formatting test',
          body: 'Exercise the displayed greeting.',
        },
      ]);

      const { findings } = await gateway.complete({ headSha, files: [{ path, content }] });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        id: '20ba72ccdb78539212b7c30c13bd16b7',
        fingerprint: '20ba72ccdb78539212b7c30c13bd16b7',
        file: path,
        headSha,
      });
      expect(findings[0]).not.toHaveProperty('line');
    },
    10_000,
  );
});
