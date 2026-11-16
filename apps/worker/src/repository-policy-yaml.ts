import { RepositoryPolicySchema, type RepositoryPolicy } from '@ctr/core';
import { isAlias, isMap, isScalar, isSeq, Composer, Parser, type Node } from 'yaml';

const MAX_BYTES = 512 * 1024;
const MAX_DEPTH = 64;
const MAX_NODES = 4096;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor', '<<']);

function invalid(): never {
  throw new Error('Invalid repository policy YAML');
}

// TextEncoder replaces unpaired surrogates, so check before measuring or accepting text.
function wellFormed(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

/** Decode one bounded YAML 1.2 document and validate the existing strict policy schema. */
export function parseRepositoryPolicyYaml(input: unknown): RepositoryPolicy {
  try {
    if (
      typeof input !== 'string' ||
      !wellFormed(input) ||
      Buffer.byteLength(input, 'utf8') > MAX_BYTES
    )
      return invalid();
    // The pinned dependency logs input tokens under either debug flag. Fail before parsing;
    // never mutate process-wide environment or console functions to suppress its output.
    if (process.env['LOG_TOKENS'] || process.env['LOG_STREAM']) return invalid();
    const composer = new Composer({
      version: '1.2',
      schema: 'core',
      merge: false,
      resolveKnownTags: false,
      uniqueKeys: true,
      strict: true,
      prettyErrors: false,
    });
    const documents = [];
    let seenDocument = false;
    for (const token of new Parser().parse(input)) {
      // Composer.end() can attach trailing directives to the previous document without
      // reporting an incomplete prelude. Inspect CST token kinds, never scalar text.
      if (token.type === 'directive' && seenDocument) return invalid();
      if (token.type === 'document') seenDocument = true;
      documents.push(...composer.next(token));
    }
    documents.push(...composer.end());
    const stream = composer.streamInfo();
    if (stream.errors.length || stream.warnings.length || documents.length !== 1) return invalid();
    const doc = documents[0];
    if (
      !doc ||
      doc.errors.length ||
      doc.warnings.length ||
      doc.directives.yaml.version !== '1.2' ||
      !doc.contents
    )
      return invalid();

    // Depth is root=1; count collections, scalars, aliases and mapping keys, not pairs.
    const pending: Array<{ node: Node; depth: number }> = [{ node: doc.contents, depth: 1 }];
    let count = 0;
    while (pending.length) {
      const entry = pending.pop();
      if (!entry || ++count > MAX_NODES || entry.depth > MAX_DEPTH) return invalid();
      const { node, depth } = entry;
      if (isAlias(node) || node.tag || ('anchor' in node && node.anchor !== undefined))
        return invalid();
      if (isScalar(node)) {
        const value: unknown = node.value;
        if (typeof value === 'string') {
          if (!wellFormed(value)) return invalid();
        } else if (typeof value === 'number') {
          if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
            return invalid();
        } else if (value !== null && typeof value !== 'boolean') return invalid();
      } else if (isSeq(node)) {
        for (const item of node.items) {
          if (!item) return invalid();
          pending.push({ node: item as Node, depth: depth + 1 });
        }
      } else if (isMap(node)) {
        for (const pair of node.items) {
          const key = pair.key;
          if (
            !isScalar(key) ||
            typeof key.value !== 'string' ||
            FORBIDDEN_KEYS.has(key.value) ||
            !pair.value
          )
            return invalid();
          pending.push(
            { node: key, depth: depth + 1 },
            { node: pair.value as Node, depth: depth + 1 },
          );
        }
      } else return invalid();
    }

    const result = RepositoryPolicySchema.safeParse(doc.toJS({ maxAliasCount: 0 }));
    if (!result.success) return invalid();
    return result.data;
  } catch {
    // Never expose parser, validation, or input-derived errors or causes.
    return invalid();
  }
}
