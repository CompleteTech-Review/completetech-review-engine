import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_REVIEW_FILE_ATTRIBUTE_BYTES,
  REVIEW_FILE_ATTRIBUTE_NAMES,
  REVIEW_LOCKFILE_NAMES,
  REVIEW_LOCKFILE_SUFFIXES,
  ReviewFileSelectionError,
  selectReviewFiles,
  type ReviewFileSelectionInput,
} from '../src/review-file-selection.js';

const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const values = ['set', 'unset', 'unspecified', 'true', 'false'];
const triples = (path: string, generated = 'unspecified', vendored = 'unspecified') =>
  `${path}\0linguist-generated\0${generated}\0${path}\0linguist-vendored\0${vendored}\0`;
const input = (paths = ['src/a.ts']): ReviewFileSelectionInput => ({
  baseSha,
  headSha,
  attributeBaseSha: baseSha,
  files: paths.map((path) => ({ path })),
  attributeOutput: paths.map((path) => triples(path)).join(''),
  mandatoryAgents: ['security-reviewer'],
  floorAgents: ['test-pilot'],
});
const rejects = (candidate: unknown) => {
  expect(() => selectReviewFiles(candidate as ReviewFileSelectionInput)).toThrow(
    ReviewFileSelectionError,
  );
  expect(() => selectReviewFiles(candidate as ReviewFileSelectionInput)).toThrow(
    'Review file selection input rejected',
  );
};

describe('resolved Linguist file selection', () => {
  it.each(values.flatMap((generated) => values.map((vendored) => [generated, vendored])))(
    'handles generated=%s vendored=%s without filtering required work',
    (generated, vendored) => {
      const result = selectReviewFiles({
        ...input(),
        attributeOutput: triples('src/a.ts', generated, vendored),
      });
      const reasons = [
        ...(['set', 'true'].includes(generated!) ? ['linguist-generated'] : []),
        ...(['set', 'true'].includes(vendored!) ? ['linguist-vendored'] : []),
      ];
      expect(result.routingPaths).toEqual(['src/a.ts']);
      expect(result.requiredAgents).toEqual(['security-reviewer', 'test-pilot']);
      expect(result.optionalPaths).toEqual(reasons.length > 0 ? [] : ['src/a.ts']);
      expect(result.excludedFiles).toEqual(
        reasons.length > 0 ? [{ path: 'src/a.ts', reasons }] : [],
      );
    },
  );

  it.each(REVIEW_LOCKFILE_NAMES)(
    'retains %s in the lockfile floor under every flag combination',
    (name) => {
      for (const generated of values) {
        for (const vendored of values) {
          const path = `vendor/nested/${name.toUpperCase()}`;
          const result = selectReviewFiles({
            ...input([path]),
            attributeOutput: triples(path, generated, vendored),
          });
          expect(result.lockfilePaths).toEqual([path]);
          expect(result.routingPaths).toEqual([path]);
          expect(result.requiredAgents).toEqual([
            'security-reviewer',
            'supply-shield',
            'test-pilot',
          ]);
        }
      }
    },
  );

  it.each(['pnpm-lock.yaml.backup', 'package.json', 'pnpm-lock.yaml/src.ts'])(
    'does not invent a lockfile floor for the unlisted basename %s',
    (path) => {
      const result = selectReviewFiles(input([path]));
      expect(result.lockfilePaths).toEqual([]);
      expect(result.optionalPaths).toEqual([path]);
    },
  );

  it.each([
    'deno.lock',
    'flake.lock',
    'custom/deps.lock',
    'vendor/unknown.lockb',
    'other.lockfile',
  ])('conservatively forces SupplyShield for plausible lockfile %s even when excluded', (path) => {
    const result = selectReviewFiles({
      ...input([path]),
      attributeOutput: triples(path, 'set', 'set'),
    });
    expect(result.lockfilePaths).toEqual([path]);
    expect(result.optionalPaths).toEqual([]);
    expect(result.routingPaths).toEqual([path]);
    expect(result.requiredAgents).toContain('supply-shield');
  });

  it('preserves previous paths, including lockfiles renamed away and files moved into generated code', () => {
    const result = selectReviewFiles({
      ...input(),
      files: [
        { path: 'archive/dependencies.txt', previousPath: 'pnpm-lock.yaml' },
        { path: 'generated/auth.ts', previousPath: 'src/auth.ts' },
      ],
      attributeOutput:
        triples('archive/dependencies.txt', 'set') +
        triples('pnpm-lock.yaml', 'set', 'set') +
        triples('generated/auth.ts', 'set') +
        triples('src/auth.ts'),
    });
    expect(result.routingPaths).toEqual([
      'archive/dependencies.txt',
      'generated/auth.ts',
      'pnpm-lock.yaml',
      'src/auth.ts',
    ]);
    expect(result.optionalPaths).toEqual(['src/auth.ts']);
    expect(result.lockfilePaths).toEqual(['pnpm-lock.yaml']);
    expect(result.requiredAgents).toContain('supply-shield');
  });

  it('deduplicates shared previous/current paths and unions every supplied required key deterministically', () => {
    const candidate = {
      ...input(['src/a.ts', 'src/b.ts']),
      files: [{ path: 'src/a.ts', previousPath: 'src/b.ts' }, { path: 'src/b.ts' }],
      mandatoryAgents: ['z-custom', 'test-pilot', 'z-custom'],
      floorAgents: ['security-reviewer', 'a-custom', 'test-pilot'],
    };
    const result = selectReviewFiles(candidate);
    expect(result.requiredAgents).toEqual([
      'a-custom',
      'security-reviewer',
      'test-pilot',
      'z-custom',
    ]);
    expect(result.routingPaths).toEqual(['src/a.ts', 'src/b.ts']);
    expect(
      selectReviewFiles({
        ...candidate,
        files: [...candidate.files].reverse(),
        mandatoryAgents: [...candidate.mandatoryAgents].reverse(),
        floorAgents: [...candidate.floorAgents].reverse(),
        attributeOutput: triples('src/b.ts') + triples('src/a.ts'),
      }),
    ).toEqual(result);
  });

  it('keeps policy and floor requirements for an empty change set', () => {
    const result = selectReviewFiles(input([]));
    expect(result.routingPaths).toEqual([]);
    expect(result.optionalPaths).toEqual([]);
    expect(result.requiredAgents).toEqual(['security-reviewer', 'test-pilot']);
    rejects({ ...input([]), attributeOutput: '\0' });
  });

  it.each([
    '',
    '/abs',
    './a',
    '../a',
    'a/../b',
    'a//b',
    'a/',
    'a\\b',
    'a\n',
    'a\0',
    '\ud800',
    'é'.repeat(2049),
  ])('rejects noncanonical or excessive path %j', (path) => {
    rejects(input([path]));
    rejects({ ...input(), files: [{ path: 'src/a.ts', previousPath: path }] });
  });

  it('preserves valid literal spaces, metacharacters and supplementary Unicode', () => {
    const paths = ['-option.ts', 'space name.ts', 'literal[*]?.ts', 'src/😀.ts', 'é'.repeat(2048)];
    expect(selectReviewFiles(input(paths)).routingPaths).toEqual([...paths].sort());
  });

  it.each(['yes', '1', 'TRUE', '', 'false\n', 'set\0extra'])(
    'rejects unsupported resolved value %j without partial exclusions',
    (value) => {
      rejects({ ...input(), attributeOutput: triples('src/a.ts', value, 'set') });
    },
  );

  it.each([
    '',
    triples('src/a.ts').slice(0, -1),
    triples('src/a.ts') + '\0',
    'src/a.ts\0linguist-generated\0set\0',
    'src/a.ts\0linguist-generated\0set\0src/a.ts\0linguist-generated\0false\0',
    triples('foreign.ts'),
    triples('src/a.ts').replace('linguist-vendored', 'unrecognized-attribute'),
  ])('rejects incomplete, duplicate, foreign or malformed output %#', (attributeOutput) => {
    rejects({ ...input(), attributeOutput });
  });

  it('requires complete metadata for previous paths and rejects duplicate current paths', () => {
    rejects({ ...input(), files: [{ path: 'src/a.ts', previousPath: 'old.ts' }] });
    rejects({ ...input(), files: [{ path: 'src/a.ts' }, { path: 'src/a.ts' }] });
    rejects({ ...input(['src/a.ts', 'src/b.ts']), attributeOutput: triples('src/a.ts') });
  });

  it('rejects mismatched provenance, extra properties and invalid identities with a fixed diagnostic', () => {
    for (const override of [
      { attributeBaseSha: headSha },
      { baseSha: 'main' },
      { headSha: `${headSha}\n` },
      { extra: true },
      { mandatoryAgents: ['Bad key'] },
      { floorAgents: [''] },
      { files: [{ path: 'src/a.ts', generated: true }] },
    ])
      rejects({ ...input(), ...override });
    rejects(null);
  });

  it('bounds file count, required key input and resolved-output size', () => {
    const paths = Array.from({ length: 300 }, (_, i) => `src/${i}.ts`);
    expect(selectReviewFiles(input(paths)).routingPaths).toHaveLength(300);
    rejects(input([...paths, 'src/extra.ts']));
    rejects({ ...input(), mandatoryAgents: Array(65).fill('security-reviewer') });
    rejects({ ...input(), floorAgents: Array(65).fill('test-pilot') });
    rejects({ ...input(), attributeOutput: 'x'.repeat(MAX_REVIEW_FILE_ATTRIBUTE_BYTES + 1) });
    rejects({ ...input(), attributeOutput: 'é'.repeat(MAX_REVIEW_FILE_ATTRIBUTE_BYTES / 2 + 1) });
  });

  it('returns owned frozen values and freezes exported selection tables', () => {
    const files = [{ path: 'pnpm-lock.yaml' }];
    const mandatoryAgents = ['security-reviewer'];
    const result = selectReviewFiles({
      ...input(),
      files,
      mandatoryAgents,
      attributeOutput: triples('pnpm-lock.yaml', 'set', 'set'),
    });
    files[0]!.path = 'other.ts';
    mandatoryAgents.length = 0;
    for (const object of [
      result,
      result.routingPaths,
      result.optionalPaths,
      result.requiredAgents,
      result.lockfilePaths,
      result.excludedFiles,
      result.excludedFiles[0]!,
      result.excludedFiles[0]!.reasons,
      REVIEW_FILE_ATTRIBUTE_NAMES,
      REVIEW_LOCKFILE_NAMES,
      REVIEW_LOCKFILE_SUFFIXES,
    ])
      expect(Object.isFrozen(object)).toBe(true);
    expect(result.routingPaths).toEqual(['pnpm-lock.yaml']);
    expect(result.requiredAgents).toEqual(['security-reviewer', 'supply-shield', 'test-pilot']);
  });

  it('accepts output resolved by Git from an owned index, including nested overrides, macros and lossy tokens', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-attribute-fixture-'));
    const environment = {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ATTR_NOSYSTEM: '1',
      LC_ALL: 'C',
    };
    const git = (args: string[], stdin?: string) =>
      execFileSync(
        'git',
        ['-c', 'core.attributesFile=/dev/null', '-c', 'core.hooksPath=/dev/null', ...args],
        { cwd: directory, env: environment, encoding: 'utf8', input: stdin, timeout: 5000 },
      );
    try {
      mkdirSync(join(directory, 'empty-template'));
      mkdirSync(join(directory, 'deep'));
      git(['init', '--quiet', '--template=empty-template']);
      writeFileSync(
        join(directory, '.gitattributes'),
        [
          '[attr]derived linguist-generated linguist-vendored',
          '*.ts derived',
          '"quoted space.ts" -linguist-generated -linguist-vendored',
          'root.ts linguist-generated=false !linguist-vendored',
          'collision.ts linguist-generated=unspecified linguist-vendored=unset',
        ].join('\n') + '\n',
      );
      writeFileSync(
        join(directory, 'deep/.gitattributes'),
        ['*.ts -linguist-generated -linguist-vendored', 'keep.ts linguist-generated=true'].join(
          '\n',
        ) + '\n',
      );
      git(['add', '--', '.gitattributes', 'deep/.gitattributes']);
      // Alter the worktree after staging: --cached must retain the owned base attributes.
      writeFileSync(join(directory, '.gitattributes'), '* linguist-generated\n');
      const paths = [
        'macro.ts',
        'quoted space.ts',
        'root.ts',
        'collision.ts',
        'deep/plain.ts',
        'deep/keep.ts',
      ];
      const attributeOutput = git(
        ['check-attr', '--cached', '-z', '--stdin', ...REVIEW_FILE_ATTRIBUTE_NAMES],
        paths.join('\0') + '\0',
      );
      const result = selectReviewFiles({ ...input(paths), attributeOutput });
      expect(result.optionalPaths).toEqual([
        'collision.ts',
        'deep/plain.ts',
        'quoted space.ts',
        'root.ts',
      ]);
      expect(result.excludedFiles).toEqual([
        { path: 'deep/keep.ts', reasons: ['linguist-generated'] },
        { path: 'macro.ts', reasons: ['linguist-generated', 'linguist-vendored'] },
      ]);
      expect(result.routingPaths).toEqual([...paths].sort());
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
