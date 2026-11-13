import { createHash } from 'node:crypto';
import type { z } from 'zod';
import {
  checkProviderRequest,
  type CheckedStructuredOutput,
  type ProviderCapabilities,
  type ProviderRequest,
} from '@ctr/core';
import {
  resolveMockFixture,
  validateMockFixture,
  type MockProviderFixture,
  type ResolvedMockFixture,
} from './mock-fixture.js';

/**
 * Prompt-hash keyed fixtures for the mock provider.
 *
 * A fixture set maps a prompt identity to one scripted response. The same prompt
 * always resolves to the same fixture, and a prompt with no fixture fails with
 * `MissingPromptFixtureError`. Nothing falls back to a heuristic, a live provider or a
 * default response. Only a set made by `definePromptFixtures` is accepted by
 * `MockProviderAdapter`, so a hand-built object cannot bring a default answer back.
 *
 * ## Identity (`ctr-prompt-fixture/v1`)
 *
 * The key is `sha256:` followed by the SHA-256 of this canonical JSON, with fields in
 * this order:
 *
 * - `identity`: the version string `ctr-prompt-fixture/v1`.
 * - `model`: the model alias, exactly as written.
 * - `messages`: every message in order, as `{ role, content }`. Content is compared
 *   byte for byte. No trimming, normalization or case folding is applied, so two
 *   prompts that differ only in whitespace have different keys.
 * - `maxOutputTokens`: the limit, or `null` when none is set.
 * - `structuredOutput`: `null`, or `{ name, schema }`. `name` is the request's name
 *   string. `schema` is a closed descriptor of the owned schema: type tags, literal
 *   values, enum values in `Object.values` order of the enum's entries (for integer-like
 *   values, ascending numeric order first), and object fields in `Object.keys` order.
 *
 * Excluded because they do not change the response: the abort signal, the provider
 * name and the adapter's capabilities. A `stream` and an `invoke` of the same request
 * share a key, so one fixture serves both. Schema identity is taken from the owned
 * schema that `validateProviderRequest` compiles. Raw Zod objects are never hashed, and
 * an unknown schema node throws rather than being hashed by accident.
 *
 * Changing any rule above changes keys. That is a fixture format break and needs a new
 * identity version.
 */
export const PROMPT_FIXTURE_IDENTITY = 'ctr-prompt-fixture/v1';

const KEY_PROVIDER = 'mock';
const KEY_CAPABILITIES: ProviderCapabilities = { streaming: true, structuredOutput: true };

export interface PromptFixtureEntry {
  readonly request: ProviderRequest<unknown>;
  readonly fixture: MockProviderFixture;
}

/**
 * A request had no fixture in its set. Thrown from `invoke` or from the first `next()`
 * of `stream`, and never normalized into a `ProviderError`. The message carries the
 * key only, never the prompt or any fixture content.
 */
export class MissingPromptFixtureError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(
      `no mock fixture for prompt key ${key} (${PROMPT_FIXTURE_IDENTITY}); add a fixture for this exact prompt`,
    );
    this.name = 'MissingPromptFixtureError';
    this.key = key;
  }
}

/**
 * An immutable map from prompt key to a resolved fixture. Build one with
 * `definePromptFixtures`. Its failures are owned copies, so they cannot change after the
 * set is built.
 */
export interface PromptFixtureSet {
  /** Number of fixtures in the set. */
  readonly size: number;
  /** Every key in the set, sorted, so a fixture author can see what is covered. */
  keys(): readonly string[];
  /** Return the fixture for a key, or throw `MissingPromptFixtureError`. */
  lookup(key: string): ResolvedMockFixture;
}

/** Sets made by `definePromptFixtures`. Membership is the only proof of origin. */
const builtSets = new WeakSet<object>();

/** True only for a set that `definePromptFixtures` built. */
export function isPromptFixtureSet(value: unknown): value is PromptFixtureSet {
  return typeof value === 'object' && value !== null && builtSets.has(value);
}

/**
 * Return the identity key of a request. The request is validated first, so an invalid
 * request throws the same `ProviderError` the adapter would throw. The name in the key is
 * the name that validation read, so the key and the check cannot disagree.
 */
export function promptFixtureKey(request: ProviderRequest<unknown>): string {
  const checked = checkProviderRequest(KEY_PROVIDER, KEY_CAPABILITIES, request, 'invoke');
  return keyFromIdentity(canonicalIdentity(request, checked));
}

/**
 * Build a fixture set. Each request is keyed and each fixture is validated here, so a
 * malformed entry fails when the set is built and not on the first call that uses it.
 *
 * Two entries with the same key are rejected even when their fixtures are identical,
 * because a prompt with two fixtures has no single answer.
 *
 * Fixtures are validated and their failures classified when the set is built. Changing
 * the original objects afterwards does not change the set. A malformed request throws a
 * `TypeError`, and so does a malformed fixture, including a `streamFailure` whose
 * `afterChunks` is not a non-negative integer. The upper bound is checked when a stream
 * starts, because it depends on the adapter's chunk size.
 */
export function definePromptFixtures(entries: readonly PromptFixtureEntry[]): PromptFixtureSet {
  const fixtures = new Map<string, ResolvedMockFixture>();

  entries.forEach((entry, index) => {
    let key: string;
    try {
      key = promptFixtureKey(entry.request);
    } catch {
      throw new TypeError(
        `prompt fixture ${index} has a request that is not a valid provider request`,
      );
    }
    if (fixtures.has(key)) {
      throw new TypeError(
        `prompt fixture ${index} duplicates key ${key}; a prompt takes one fixture`,
      );
    }
    const checked = validateMockFixture(entry.fixture);
    if (
      checked.outcome === 'success' &&
      checked.streamFailure !== undefined &&
      (!Number.isInteger(checked.streamFailure.afterChunks) ||
        checked.streamFailure.afterChunks < 0)
    ) {
      throw new TypeError(
        `prompt fixture ${index} streamFailure.afterChunks must be a non-negative integer`,
      );
    }
    fixtures.set(key, resolveMockFixture(checked));
  });

  const sortedKeys = Object.freeze([...fixtures.keys()].sort());
  const set: PromptFixtureSet = Object.freeze({
    size: fixtures.size,
    keys: () => sortedKeys,
    lookup(key: string): ResolvedMockFixture {
      const fixture = fixtures.get(key);
      if (fixture === undefined) {
        throw new MissingPromptFixtureError(key);
      }
      return fixture;
    },
  });
  builtSets.add(set);
  return set;
}

interface CanonicalIdentity {
  readonly identity: typeof PROMPT_FIXTURE_IDENTITY;
  readonly model: string;
  readonly messages: readonly { readonly role: string; readonly content: string }[];
  readonly maxOutputTokens: number | null;
  readonly structuredOutput: null | {
    readonly name: string;
    readonly schema: unknown;
  };
}

function canonicalIdentity(
  request: ProviderRequest<unknown>,
  checked: CheckedStructuredOutput | undefined,
): CanonicalIdentity {
  // The name and schema come from the one validated read. The request is not read again
  // for them, so a getter cannot change the identity after the check.
  const structuredOutput: CanonicalIdentity['structuredOutput'] =
    checked === undefined ? null : { name: checked.name, schema: describeSchema(checked.schema) };
  return {
    identity: PROMPT_FIXTURE_IDENTITY,
    model: request.model,
    messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
    maxOutputTokens: request.maxOutputTokens ?? null,
    structuredOutput,
  };
}

function keyFromIdentity(identity: CanonicalIdentity): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
}

/**
 * Describe a schema compiled by `validateProviderRequest`. Only the declarative subset
 * that the compiler accepts can appear here, so the walk covers those node types and
 * nothing else. An unknown node is an internal error. It throws instead of being
 * hashed, so a future Zod change cannot silently change identities.
 */
function describeSchema(schema: z.ZodType): unknown {
  const def = (schema as unknown as { readonly _zod: { readonly def: DefRecord } })._zod.def;
  switch (def.type) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'null':
      return { type: def.type };
    case 'literal':
      return { type: 'literal', value: (def.values as readonly unknown[])[0] ?? null };
    case 'enum':
      return { type: 'enum', values: Object.values(def.entries as Record<string, unknown>) };
    case 'array':
      return { type: 'array', element: describeSchema(def.element as z.ZodType) };
    case 'optional':
    case 'nullable':
    case 'nonoptional':
      return { type: def.type, inner: describeSchema(def.innerType as z.ZodType) };
    case 'object':
      return {
        type: 'object',
        fields: Object.entries(def.shape as Record<string, z.ZodType>).map(([key, value]) => ({
          key,
          schema: describeSchema(value),
        })),
      };
    default:
      throw new TypeError(`unsupported schema node in prompt identity: ${String(def.type)}`);
  }
}

type DefRecord = { readonly type: unknown } & Record<string, unknown>;
