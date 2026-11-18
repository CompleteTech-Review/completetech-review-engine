import { z } from 'zod';
import { matchesRepositoryPath } from './routing.js';

/**
 * Changed-area taxonomy used by routing. Product Spec v1.2 §7 routing rows are not
 * in the repository, so this list is a replacement-contract derivation (see
 * docs/spec/replacement-contract-v1.md and docs/architecture/changed-areas.md):
 * one area per review discipline in the specialist catalog that a file path can
 * reliably indicate, plus `general` for paths no rule recognises. It is not a
 * reconstruction of the original §7 table.
 */
export const CHANGED_AREA_TAXONOMY_VERSION = 'ctr-areas-v1' as const;

export const CHANGED_AREAS = [
  'ai-ml',
  'api',
  'auth-security',
  'ci-cd',
  'configuration',
  'database',
  'dependencies',
  'documentation',
  'frontend',
  'general',
  'infrastructure',
  'localization',
  'observability',
  'source',
  'tests',
] as const;
export const ChangedAreaSchema = z.enum(CHANGED_AREAS);
export type ChangedArea = z.infer<typeof ChangedAreaSchema>;

/** Fallback for a path that matches no rule, so every path maps to an area. */
export const FALLBACK_CHANGED_AREA: ChangedArea = 'general';

export interface ChangedAreaRule {
  readonly area: ChangedArea;
  /** Lowercase repository globs, matched against the lowercased path. */
  readonly patterns: readonly string[];
}

/** Dense `area: glob glob ...` table; split into rules below. */
const RULE_TABLE: readonly (readonly [ChangedArea, string])[] = [
  ['ai-ml', '**/prompts/** **/prompt/** **/llm/** **/ml/** **/*.prompt **/*.ipynb'],
  [
    'api',
    '**/api/** **/apis/** **/routes/** **/controllers/** **/handlers/** **/graphql/** **/*.proto **/*.graphql **/*.gql **/openapi*.json **/openapi*.yaml **/openapi*.yml **/swagger*.json **/swagger*.yaml',
  ],
  [
    'auth-security',
    '**/auth/** **/authn/** **/authz/** **/authentication/** **/authorization/** **/security/** **/crypto/** **/permissions/** **/secrets/** **/session/** **/sessions/** **/oauth/** **/*auth*.* **/*crypto*.* **/*secret*.* **/*permission*.* **/*session*.* **/*token*.* **/*.pem **/*.key **/security.md **/codeowners',
  ],
  [
    'ci-cd',
    '.github/workflows/** .github/actions/** .gitlab-ci.yml .gitlab/** .circleci/** .buildkite/** jenkinsfile **/jenkinsfile azure-pipelines.yml .travis.yml bitbucket-pipelines.yml .github/dependabot.yml .github/renovate.json renovate.json',
  ],
  [
    'configuration',
    '**/*.yaml **/*.yml **/*.toml **/*.ini **/*.cfg **/*.conf **/*.env **/.env **/.env.* **/*.properties **/tsconfig*.json **/.eslintrc* **/eslint.config.* **/.prettierrc* **/turbo.json **/config/** **/configs/** **/settings/**',
  ],
  [
    'database',
    '**/*.sql **/migrations/** **/migration/** **/db/** **/database/** **/schema.prisma **/*.prisma **/seeds/**',
  ],
  [
    'dependencies',
    '**/package.json **/pnpm-lock.yaml **/package-lock.json **/npm-shrinkwrap.json **/yarn.lock **/bun.lockb **/pnpm-workspace.yaml **/requirements*.txt **/pipfile **/pipfile.lock **/poetry.lock **/pyproject.toml **/uv.lock **/go.mod **/go.sum **/cargo.toml **/cargo.lock **/gemfile **/gemfile.lock **/composer.json **/composer.lock **/pom.xml **/build.gradle **/build.gradle.kts **/gradle.lockfile **/packages.lock.json **/*.csproj **/vendor/** **/third_party/**',
  ],
  [
    'documentation',
    '**/*.md **/*.mdx **/*.markdown **/*.rst **/*.adoc **/docs/** **/doc/** **/readme **/readme.* **/changelog **/changelog.* **/license **/license.* **/contributing **/contributing.*',
  ],
  [
    'frontend',
    '**/*.tsx **/*.jsx **/*.vue **/*.svelte **/*.css **/*.scss **/*.sass **/*.less **/*.html **/*.htm **/components/** **/pages/** **/ui/** **/styles/** **/frontend/** **/web/** **/public/**',
  ],
  [
    'infrastructure',
    '**/*.tf **/*.tfvars **/*.hcl **/dockerfile **/dockerfile.* **/*.dockerfile **/docker-compose*.yml **/docker-compose*.yaml **/compose.yml **/compose.yaml **/infra/** **/infrastructure/** **/terraform/** **/helm/** **/k8s/** **/kubernetes/** **/deploy/** **/deployment/** **/ansible/** **/chart.yaml **/fly.toml **/vercel.json **/netlify.toml **/procfile',
  ],
  [
    'localization',
    '**/locales/** **/locale/** **/i18n/** **/l10n/** **/translations/** **/*.po **/*.pot **/*.xliff **/*.xlf',
  ],
  [
    'observability',
    '**/observability/** **/telemetry/** **/logging/** **/metrics/** **/tracing/** **/monitoring/** **/alerts/** **/dashboards/** **/*logger*.* **/*telemetry*.* **/*metrics*.* **/*tracing*.*',
  ],
  [
    'source',
    '**/*.c **/*.cc **/*.cpp **/*.cs **/*.cts **/*.ex **/*.exs **/*.go **/*.h **/*.hpp **/*.java **/*.js **/*.jsx **/*.kt **/*.kts **/*.mjs **/*.cjs **/*.mts **/*.php **/*.py **/*.rb **/*.rs **/*.scala **/*.sh **/*.swift **/*.ts **/*.tsx **/*.vue **/*.svelte',
  ],
  [
    'tests',
    '**/test/** **/tests/** **/__tests__/** spec/** **/e2e/** **/fixtures/** **/*.test.* **/*.spec.* **/*_test.* **/test_*.* **/vitest.config.* **/jest.config.* **/playwright.config.*',
  ],
];

/**
 * Path rules for each area. A path collects every area whose rule matches; rules
 * are additive, never first-match, so a test under `src/auth/` is both `tests` and
 * `auth-security`. Matching is case-insensitive so `Auth/` and `auth/` route alike.
 */
export const CHANGED_AREA_RULES: readonly ChangedAreaRule[] = RULE_TABLE.map(([area, table]) => ({
  area,
  patterns: table.split(/\s+/).filter((pattern) => pattern.length > 0),
}));

const RepositoryChangedPathSchema = z
  .string()
  .transform((value) => value.replaceAll('\\', '/').replace(/^(?:\.\/)+/, ''))
  .refine((value) => value.length > 0 && !value.startsWith('/'), {
    message: 'changed path must be a non-empty repository-relative path',
  })
  .refine((value) => !value.split('/').some((segment) => segment === '..'), {
    message: 'changed path must not contain .. segments',
  });

export const ChangedFileAreasSchema = z
  .object({
    path: z.string().min(1),
    areas: z.array(ChangedAreaSchema).min(1),
  })
  .strict();
export type ChangedFileAreas = z.infer<typeof ChangedFileAreasSchema>;

export const ChangedAreaSummarySchema = z
  .object({
    area: ChangedAreaSchema,
    paths: z.array(z.string().min(1)).min(1),
  })
  .strict();
export type ChangedAreaSummary = z.infer<typeof ChangedAreaSummarySchema>;

/**
 * The deterministic classification recorded on a review run: every changed file
 * with its sorted areas, and the inverse index from area to files. Paths and areas
 * are sorted and deduplicated, so the record depends only on the set of paths.
 */
export const ChangedAreaClassificationSchema = z
  .object({
    taxonomyVersion: z.literal(CHANGED_AREA_TAXONOMY_VERSION),
    files: z.array(ChangedFileAreasSchema),
    areas: z.array(ChangedAreaSummarySchema),
  })
  .strict()
  .superRefine((value, context) => {
    const paths = value.files.map((file) => file.path);
    if (paths.some((path, index) => index > 0 && compare(paths[index - 1]!, path) >= 0)) {
      context.addIssue({ code: 'custom', message: 'files must be sorted and unique' });
    }
    for (const file of value.files) {
      if (file.areas.some((area, index) => index > 0 && file.areas[index - 1]! >= area)) {
        context.addIssue({ code: 'custom', message: 'file areas must be sorted and unique' });
      }
    }
    const expected = summarize(value.files);
    if (JSON.stringify(expected) !== JSON.stringify(value.areas)) {
      context.addIssue({ code: 'custom', message: 'area index must match the file areas' });
    }
  });
export type ChangedAreaClassification = z.infer<typeof ChangedAreaClassificationSchema>;

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function summarize(files: readonly ChangedFileAreas[]): ChangedAreaSummary[] {
  return CHANGED_AREAS.flatMap((area) => {
    const paths = files.filter((file) => file.areas.includes(area)).map((file) => file.path);
    return paths.length > 0 ? [{ area, paths }] : [];
  });
}

/** Every area whose rule matches the path, or the fallback; never empty. */
export function classifyChangedPath(path: string): ChangedArea[] {
  const normalized = RepositoryChangedPathSchema.parse(path);
  const lowered = normalized.toLowerCase();
  const areas = CHANGED_AREA_RULES.filter((rule) =>
    rule.patterns.some((pattern) => matchesRepositoryPath(pattern, lowered)),
  ).map((rule) => rule.area);
  const unique = [...new Set(areas)].sort(compare);
  return unique.length > 0 ? unique : [FALLBACK_CHANGED_AREA];
}

/**
 * Classify a pull request's changed paths. Paths are normalized (backslashes and
 * a leading `./`), deduplicated and sorted; empty, absolute or `..` paths are
 * rejected rather than silently dropped, because an unclassified file could skip
 * a required review. An empty change set yields an empty classification.
 */
export function classifyChangedAreas(changedPaths: readonly string[]): ChangedAreaClassification {
  const paths = [
    ...new Set(changedPaths.map((path) => RepositoryChangedPathSchema.parse(path))),
  ].sort(compare);
  const files = paths.map((path) => ({ path, areas: classifyChangedPath(path) }));
  return ChangedAreaClassificationSchema.parse({
    taxonomyVersion: CHANGED_AREA_TAXONOMY_VERSION,
    files,
    areas: summarize(files),
  });
}
