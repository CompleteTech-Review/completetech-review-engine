import { z } from 'zod';

/** New replacement selection contract, independent of the ctr-areas-v1 taxonomy. */
export const REVIEW_FILE_SELECTION_VERSION = 'ctr-review-files-v1' as const;
export const REVIEW_FILE_ATTRIBUTE_NAMES = Object.freeze([
  'linguist-generated',
  'linguist-vendored',
] as const);
export const MAX_REVIEW_FILE_ATTRIBUTE_BYTES = 5 * 1024 * 1024;

/** Explicit replacement names, supplemented by conservative lockfile suffixes. */
export const REVIEW_LOCKFILE_NAMES = Object.freeze([
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
  'gradle.lockfile',
  'npm-shrinkwrap.json',
  'package-lock.json',
  'packages.lock.json',
  'package.resolved',
  'pipfile.lock',
  'pnpm-lock.yaml',
  'poetry.lock',
  'uv.lock',
  'yarn.lock',
]);
export const REVIEW_LOCKFILE_SUFFIXES = Object.freeze(['.lock', '.lockb', '.lockfile'] as const);

type AttributeName = (typeof REVIEW_FILE_ATTRIBUTE_NAMES)[number];
const encoder = new TextEncoder();
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (values: readonly string[]) => [...new Set(values)].sort(compare);
const hash = z.string().regex(/^[0-9a-f]{40}(?![\s\S])/);
const agentKey = z
  .string()
  .max(63)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/);
const path = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !/[\p{Cc}\\\uD800-\uDFFF]/u.test(value) &&
      !value.split('/').some((part) => part === '' || part === '.' || part === '..') &&
      encoder.encode(value).length <= 4096,
  );
const InputSchema = z
  .strictObject({
    baseSha: hash,
    headSha: hash,
    attributeBaseSha: hash,
    files: z.array(z.strictObject({ path, previousPath: path.optional() })).max(300),
    attributeOutput: z
      .string()
      .max(MAX_REVIEW_FILE_ATTRIBUTE_BYTES)
      .refine((value) => encoder.encode(value).length <= MAX_REVIEW_FILE_ATTRIBUTE_BYTES),
    mandatoryAgents: z.array(agentKey).max(64),
    floorAgents: z.array(agentKey).max(64),
  })
  .refine((value) => value.attributeBaseSha === value.baseSha)
  .refine((value) => new Set(value.files.map((file) => file.path)).size === value.files.length);

export interface ReviewFileSelectionInput {
  readonly baseSha: string;
  readonly headSha: string;
  /** Supplied provenance must agree; this pure function does not authenticate it. */
  readonly attributeBaseSha: string;
  readonly files: readonly { readonly path: string; readonly previousPath?: string }[];
  /** Complete git check-attr -z output for both attributes and every current/previous path. */
  readonly attributeOutput: string;
  readonly mandatoryAgents: readonly string[];
  readonly floorAgents: readonly string[];
}

export interface ReviewFileSelection {
  readonly version: typeof REVIEW_FILE_SELECTION_VERSION;
  readonly baseSha: string;
  readonly headSha: string;
  readonly attributeBaseSha: string;
  /** Full path set for required work and mandatory condition evaluation. Never filtered. */
  readonly routingPaths: readonly string[];
  /** Only this optional-content set may omit generated/vendored paths. */
  readonly optionalPaths: readonly string[];
  readonly excludedFiles: readonly {
    readonly path: string;
    readonly reasons: readonly AttributeName[];
  }[];
  readonly lockfilePaths: readonly string[];
  /** Union of every supplied mandatory/floor key and the lockfile floor. */
  readonly requiredAgents: readonly string[];
}

export class ReviewFileSelectionError extends Error {
  constructor() {
    super('Review file selection input rejected');
    this.name = 'ReviewFileSelectionError';
  }
}

function readAttributes(output: string, paths: readonly string[]) {
  const records = new Map<string, Map<AttributeName, boolean>>();
  for (const name of paths) records.set(name, new Map());
  if (paths.length === 0) {
    if (output !== '') throw new ReviewFileSelectionError();
    return records;
  }
  if (!output.endsWith('\0')) throw new ReviewFileSelectionError();
  const fields = output.slice(0, -1).split('\0');
  if (fields.length !== paths.length * REVIEW_FILE_ATTRIBUTE_NAMES.length * 3) {
    throw new ReviewFileSelectionError();
  }
  for (let index = 0; index < fields.length; index += 3) {
    const attributes = records.get(fields[index]!);
    const name = fields[index + 1]!;
    const value = fields[index + 2]!;
    if (
      !attributes ||
      (name !== 'linguist-generated' && name !== 'linguist-vendored') ||
      attributes.has(name) ||
      !['set', 'unset', 'unspecified', 'true', 'false'].includes(value)
    ) {
      throw new ReviewFileSelectionError();
    }
    attributes.set(name, value === 'set' || value === 'true');
  }
  if ([...records.values()].some((attributes) => attributes.size !== 2)) {
    throw new ReviewFileSelectionError();
  }
  return records;
}

/**
 * Decode resolved attributes and prepare optional file selection. No I/O, Git
 * attribute evaluation, source authentication or routing/execution is performed.
 * A trusted producer must supply base-tree-only attributes for all current and
 * previous paths, and the consumer must use routingPaths for required work.
 * Any invalid record rejects the entire selection with a fixed diagnostic.
 */
export function selectReviewFiles(input: ReviewFileSelectionInput): ReviewFileSelection {
  try {
    // Zod takes owned snapshots before any selection uses the supplied data.
    const parsed = InputSchema.parse(input);
    const routingPaths = sortedUnique(
      parsed.files.flatMap((file) =>
        file.previousPath === undefined ? [file.path] : [file.path, file.previousPath],
      ),
    );
    const attributes = readAttributes(parsed.attributeOutput, routingPaths);
    const optionalPaths: string[] = [];
    const excludedFiles: { path: string; reasons: readonly AttributeName[] }[] = [];
    for (const name of routingPaths) {
      const reasons = REVIEW_FILE_ATTRIBUTE_NAMES.filter((attribute) =>
        attributes.get(name)!.get(attribute),
      );
      if (reasons.length === 0) optionalPaths.push(name);
      else excludedFiles.push(Object.freeze({ path: name, reasons: Object.freeze(reasons) }));
    }
    // Case-insensitive names deliberately over-route, like ctr-areas-v1.
    const lockfilePaths = routingPaths.filter((name) => {
      const basename = name.split('/').at(-1)!.toLowerCase();
      return (
        REVIEW_LOCKFILE_NAMES.includes(basename) ||
        REVIEW_LOCKFILE_SUFFIXES.some((suffix) => basename.endsWith(suffix))
      );
    });
    return Object.freeze({
      version: REVIEW_FILE_SELECTION_VERSION,
      baseSha: parsed.baseSha,
      headSha: parsed.headSha,
      attributeBaseSha: parsed.attributeBaseSha,
      routingPaths: Object.freeze(routingPaths),
      optionalPaths: Object.freeze(optionalPaths),
      excludedFiles: Object.freeze(excludedFiles),
      lockfilePaths: Object.freeze(lockfilePaths),
      requiredAgents: Object.freeze(
        sortedUnique([
          ...parsed.mandatoryAgents,
          ...parsed.floorAgents,
          ...(lockfilePaths.length > 0 ? ['supply-shield'] : []),
        ]),
      ),
    });
  } catch {
    throw new ReviewFileSelectionError();
  }
}
