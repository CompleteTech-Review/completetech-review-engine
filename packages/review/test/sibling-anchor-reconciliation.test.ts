import { describe, expect, it } from 'vitest';
import { buildFindingFingerprintV2 } from '@ctr/core';
import {
  extractAnchors,
  FingerprintAnchorError,
  type AnchorSpec,
  type SourceAnchor,
} from '../src/fingerprint-anchor.js';
import { MockModelGateway } from '../src/index.js';

const FILE = 'src/siblings.ts';
const RULE = 'security/no-eval';
const AGENT_ID = 'mock-reviewer';
const ANCHOR_CODEC = 'typescript-5.9.3/ast-v1';
const FINGERPRINT_ALGORITHM = 'ctr-finding/v2';

type SiblingKey = 'runPrimary' | 'runFallback';
type RevisionId = 'r1' | 'r2' | 'r3' | 'r4';

interface HandLabelledSite {
  readonly specLine: number;
  readonly specColumn: number;
  readonly expected:
    | {
        readonly present: true;
        readonly line: number;
        readonly anchor: string;
        readonly discriminator: string;
        readonly fingerprint: string;
      }
    | {
        readonly present: false;
      };
}

interface RevisionFixture {
  readonly id: RevisionId;
  readonly label: string;
  readonly headSha: string;
  readonly content: string;
  readonly sites: Record<SiblingKey, HandLabelledSite>;
}

// Hand-labelled golden identities for TypeScript 5.9.3 ast-v1 under ctr-finding/v2.
// FunctionDeclaration = 263, Identifier = 80.
const PRIMARY_ANCHOR = JSON.stringify([
  JSON.stringify(['263:runPrimary']),
  JSON.stringify(['call', false, [80, 'eval'], null, [[80, 'input']]]),
]);
const FALLBACK_ANCHOR = JSON.stringify([
  JSON.stringify(['263:runFallback']),
  JSON.stringify(['call', false, [80, 'eval'], null, [[80, 'input']]]),
]);
const PRIMARY_FINGERPRINT = 'fe7b5191b9d2d53222e7f95d0cb3d90d';
const FALLBACK_FINGERPRINT = '0eb2682ac450c288994731e8bd30c111';

const REVISIONS: readonly RevisionFixture[] = [
  {
    id: 'r1',
    label: 'initial sibling functions in source order',
    headSha: '1'.repeat(40),
    content: [
      'export function runPrimary(input: string) {',
      '  eval(input);',
      '}',
      '',
      'export function runFallback(input: string) {',
      '  eval(input);',
      '}',
      '',
    ].join('\n'),
    sites: {
      runPrimary: {
        specLine: 2,
        specColumn: 3,
        expected: {
          present: true,
          line: 2,
          anchor: PRIMARY_ANCHOR,
          discriminator: 'null',
          fingerprint: PRIMARY_FINGERPRINT,
        },
      },
      runFallback: {
        specLine: 6,
        specColumn: 3,
        expected: {
          present: true,
          line: 6,
          anchor: FALLBACK_ANCHOR,
          discriminator: 'null',
          fingerprint: FALLBACK_FINGERPRINT,
        },
      },
    },
  },
  {
    id: 'r2',
    label: 'reorder both sibling functions',
    headSha: '2'.repeat(40),
    content: [
      'export function runFallback(input: string) {',
      '  eval(input);',
      '}',
      '',
      'export function runPrimary(input: string) {',
      '  eval(input);',
      '}',
      '',
    ].join('\n'),
    sites: {
      runFallback: {
        specLine: 2,
        specColumn: 3,
        expected: {
          present: true,
          line: 2,
          anchor: FALLBACK_ANCHOR,
          discriminator: 'null',
          fingerprint: FALLBACK_FINGERPRINT,
        },
      },
      runPrimary: {
        specLine: 6,
        specColumn: 3,
        expected: {
          present: true,
          line: 6,
          anchor: PRIMARY_ANCHOR,
          discriminator: 'null',
          fingerprint: PRIMARY_FINGERPRINT,
        },
      },
    },
  },
  {
    id: 'r3',
    label: 'remove the statement from runPrimary',
    headSha: '3'.repeat(40),
    content: [
      'export function runFallback(input: string) {',
      '  eval(input);',
      '}',
      '',
      'export function runPrimary(input: string) {',
      '  return input;',
      '}',
      '',
    ].join('\n'),
    sites: {
      runFallback: {
        specLine: 2,
        specColumn: 3,
        expected: {
          present: true,
          line: 2,
          anchor: FALLBACK_ANCHOR,
          discriminator: 'null',
          fingerprint: FALLBACK_FINGERPRINT,
        },
      },
      runPrimary: {
        specLine: 6,
        specColumn: 3,
        expected: {
          present: false,
        },
      },
    },
  },
  {
    id: 'r4',
    label: 'restore the statement in runPrimary after unrelated line shifts',
    headSha: '4'.repeat(40),
    content: [
      '// Unrelated header comment',
      '// Added before both sibling functions',
      'export function unrelatedHelper(value: string) {',
      '  return value.trim();',
      '}',
      '',
      'export function runFallback(input: string) {',
      '  eval(input);',
      '}',
      '',
      'export function runPrimary(input: string) {',
      '  eval(input);',
      '}',
      '',
    ].join('\n'),
    sites: {
      runFallback: {
        specLine: 8,
        specColumn: 3,
        expected: {
          present: true,
          line: 8,
          anchor: FALLBACK_ANCHOR,
          discriminator: 'null',
          fingerprint: FALLBACK_FINGERPRINT,
        },
      },
      runPrimary: {
        specLine: 12,
        specColumn: 3,
        expected: {
          present: true,
          line: 12,
          anchor: PRIMARY_ANCHOR,
          discriminator: 'null',
          fingerprint: PRIMARY_FINGERPRINT,
        },
      },
    },
  },
];

function fingerprintFor(anchor: SourceAnchor): string {
  return buildFindingFingerprintV2({
    agentId: AGENT_ID,
    rule: RULE,
    file: FILE,
    identity: ['source', ANCHOR_CODEC, anchor.anchor, anchor.discriminator],
  });
}

function specFor(site: HandLabelledSite): AnchorSpec {
  return {
    file: FILE,
    rule: RULE,
    line: site.specLine,
    column: site.specColumn,
  };
}

describe('sibling anchor reconciliation across four revisions', () => {
  it('matches the hand-labelled line, anchor, and fingerprint table at every revision', async () => {
    expect(PRIMARY_ANCHOR).not.toBe(FALLBACK_ANCHOR);
    expect(PRIMARY_FINGERPRINT).not.toBe(FALLBACK_FINGERPRINT);

    const observed = new Map<RevisionId, Partial<Record<SiblingKey, SourceAnchor>>>();

    for (const revision of REVISIONS) {
      const files = [{ path: FILE, content: revision.content }];
      const presentKeys = (Object.keys(revision.sites) as SiblingKey[]).filter(
        (key) => revision.sites[key].expected.present,
      );
      const absentKeys = (Object.keys(revision.sites) as SiblingKey[]).filter(
        (key) => !revision.sites[key].expected.present,
      );

      const anchors = await extractAnchors(
        files,
        presentKeys.map((key) => specFor(revision.sites[key])),
      );
      expect(anchors).toHaveLength(presentKeys.length);

      const revisionObserved: Partial<Record<SiblingKey, SourceAnchor>> = {};
      for (const [index, key] of presentKeys.entries()) {
        const anchor = anchors[index];
        const expected = revision.sites[key].expected;
        expect(expected.present).toBe(true);
        if (!expected.present || !anchor) {
          throw new Error(`Expected anchor for ${revision.id}/${key}`);
        }
        const fingerprint = fingerprintFor(anchor);
        expect(anchor).toStrictEqual({
          line: expected.line,
          anchor: expected.anchor,
          discriminator: expected.discriminator,
        });
        expect(fingerprint).toBe(expected.fingerprint);

        // Neither sibling may inherit the other's anchor or fingerprint.
        const siblingAnchor = key === 'runPrimary' ? FALLBACK_ANCHOR : PRIMARY_ANCHOR;
        const siblingFingerprint =
          key === 'runPrimary' ? FALLBACK_FINGERPRINT : PRIMARY_FINGERPRINT;
        expect(anchor.anchor).not.toBe(siblingAnchor);
        expect(fingerprint).not.toBe(siblingFingerprint);

        revisionObserved[key] = anchor;
      }

      for (const key of absentKeys) {
        const error = await extractAnchors(files, [specFor(revision.sites[key])]).catch(
          (err: unknown) => err,
        );
        expect(error).toBeInstanceOf(FingerprintAnchorError);
        expect((error as FingerprintAnchorError).code).toBe('UNANCHORABLE');
      }

      observed.set(revision.id, revisionObserved);
    }

    // runPrimary recovers its original identity after removal and unrelated line shifts.
    const r1Primary = observed.get('r1')?.runPrimary;
    const r2Primary = observed.get('r2')?.runPrimary;
    const r4Primary = observed.get('r4')?.runPrimary;
    expect(r1Primary).toBeDefined();
    expect(r2Primary).toBeDefined();
    expect(r4Primary).toBeDefined();
    expect(r3Has(observed.get('r3'), 'runPrimary')).toBe(false);
    expect(r4Primary?.anchor).toBe(r1Primary?.anchor);
    expect(r4Primary?.discriminator).toBe(r1Primary?.discriminator);
    expect(fingerprintFor(r4Primary!)).toBe(fingerprintFor(r1Primary!));
    expect([r1Primary?.line, r2Primary?.line, r4Primary?.line]).toStrictEqual([2, 6, 12]);

    // runFallback retains its own identity across reorder, sibling removal, and line shifts.
    const fallbackLines = REVISIONS.map((revision) => {
      const entry = observed.get(revision.id)?.runFallback;
      expect(entry?.anchor).toBe(FALLBACK_ANCHOR);
      expect(fingerprintFor(entry!)).toBe(FALLBACK_FINGERPRINT);
      return entry?.line;
    });
    expect(fallbackLines).toStrictEqual([6, 2, 2, 8]);
  }, 30_000);

  it('keeps MockModelGateway selecting only the first occurrence per file', async () => {
    const gateway = new MockModelGateway();

    for (const [revision, expectedFingerprint, expectedLine] of [
      [REVISIONS[0]!, PRIMARY_FINGERPRINT, 2],
      [REVISIONS[1]!, FALLBACK_FINGERPRINT, 2],
    ] as const) {
      const response = await gateway.complete({
        headSha: revision.headSha,
        files: [{ path: FILE, content: revision.content }],
      });
      expect(response.fingerprintIdentity).toStrictEqual({
        algorithm: FINGERPRINT_ALGORITHM,
        anchorCodec: ANCHOR_CODEC,
      });
      const evalFindings = response.findings.filter(
        (finding) => finding.title === 'Avoid eval() on untrusted input',
      );
      expect(evalFindings).toHaveLength(1);
      expect(evalFindings[0]?.fingerprint).toBe(expectedFingerprint);
      expect(evalFindings[0]?.line).toBe(expectedLine);
    }
  }, 20_000);

  it('fails safely on an ambiguous duplicate statement within a single scope', async () => {
    const duplicate = [
      'export function runPrimary(input: string) {',
      '  eval(input);',
      '  eval(input);',
      '}',
      '',
    ].join('\n');

    const error = await extractAnchors(
      [{ path: FILE, content: duplicate }],
      [{ file: FILE, rule: RULE, line: 2, column: 3 }],
    ).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(FingerprintAnchorError);
    expect((error as FingerprintAnchorError).code).toBe('UNANCHORABLE');
    expect((error as Error).message).toBe('Fingerprint anchor error: UNANCHORABLE');
    expect((error as Error).message).not.toContain('runPrimary');
    expect((error as Error).message).not.toContain('eval');
  }, 10_000);
});

function r3Has(record: Partial<Record<SiblingKey, SourceAnchor>> | undefined, key: SiblingKey) {
  return record?.[key] !== undefined;
}
