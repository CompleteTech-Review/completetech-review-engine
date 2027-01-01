/**
 * Internal duplicate-member scanner for structured JSON output text.
 *
 * `JSON.parse` silently keeps the last occurrence when an object repeats a member name.
 * This iterative scanner walks the raw JSON text before parsing so repeated decoded
 * member names within any object — including escaped equivalents such as `\u0061` and
 * `a` — are rejected as ambiguous while identical names in sibling objects stay legal.
 *
 * Nesting depth is bounded so deeply nested inputs fail immediately without recursion
 * or handing excessive nesting to `JSON.parse`. Malformed JSON is left for `JSON.parse`
 * to reject through the existing `ProviderError` path.
 */

export const MAX_STRUCTURED_JSON_DEPTH = 64;

export type StructuredJsonMemberCheck = 'unique' | 'duplicate' | 'depth_exceeded' | 'malformed';

type StackFrame =
  | { readonly kind: 'array'; phase: 'first_value_or_end' | 'value' | 'comma_or_end' }
  | {
      readonly kind: 'object';
      phase: 'first_key_or_end' | 'key' | 'colon' | 'value' | 'comma_or_end';
      readonly keys: Set<string>;
    };

function skipWhitespace(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      index += 1;
    } else {
      break;
    }
  }
  return index;
}

function scanStringEnd(text: string, quoteIndex: number): number {
  let index = quoteIndex + 1;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 0x5c) {
      index += 2;
      if (index > text.length) return -1;
      continue;
    }
    if (code === 0x22) {
      return index + 1;
    }
    index += 1;
  }
  return -1;
}

function decodeJsonString(text: string, start: number, end: number): string | undefined {
  try {
    const decoded: unknown = JSON.parse(text.slice(start, end));
    return typeof decoded === 'string' ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function isPrimitiveDelimiter(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x2c ||
    code === 0x5d ||
    code === 0x7d ||
    code === 0x3a ||
    code === 0x22 ||
    code === 0x7b ||
    code === 0x5b
  );
}

/**
 * Inspect original JSON text for duplicate decoded object member names.
 *
 * Returns:
 * - `'unique'` when the text has no repeated decoded member names within any object.
 * - `'duplicate'` when any object repeats a member name after JSON string decoding.
 * - `'depth_exceeded'` when object/array nesting exceeds `MAX_STRUCTURED_JSON_DEPTH`.
 * - `'malformed'` when the text does not follow JSON container/string structure so the
 *   caller can let `JSON.parse` handle it as before.
 */
export function checkStructuredJsonMemberUniqueness(text: string): StructuredJsonMemberCheck {
  const stack: StackFrame[] = [];
  let index = 0;
  let topLevelDone = false;

  const isExpectingValue = (): boolean => {
    const top = stack[stack.length - 1];
    if (top === undefined) return !topLevelDone;
    if (top.kind === 'array') {
      return top.phase === 'first_value_or_end' || top.phase === 'value';
    }
    return top.phase === 'value';
  };

  const completeValue = (): void => {
    const top = stack[stack.length - 1];
    if (top === undefined) {
      topLevelDone = true;
    } else {
      top.phase = 'comma_or_end';
    }
  };

  while (true) {
    index = skipWhitespace(text, index);
    if (index >= text.length) {
      return stack.length === 0 && topLevelDone ? 'unique' : 'malformed';
    }

    const ch = text[index];
    const top = stack[stack.length - 1];

    if (ch === '{') {
      if (!isExpectingValue()) return 'malformed';
      if (stack.length >= MAX_STRUCTURED_JSON_DEPTH) return 'depth_exceeded';
      stack.push({ kind: 'object', phase: 'first_key_or_end', keys: new Set<string>() });
      index += 1;
      continue;
    }

    if (ch === '[') {
      if (!isExpectingValue()) return 'malformed';
      if (stack.length >= MAX_STRUCTURED_JSON_DEPTH) return 'depth_exceeded';
      stack.push({ kind: 'array', phase: 'first_value_or_end' });
      index += 1;
      continue;
    }

    if (ch === '}') {
      if (
        top === undefined ||
        top.kind !== 'object' ||
        (top.phase !== 'first_key_or_end' && top.phase !== 'comma_or_end')
      ) {
        return 'malformed';
      }
      stack.pop();
      completeValue();
      index += 1;
      continue;
    }

    if (ch === ']') {
      if (
        top === undefined ||
        top.kind !== 'array' ||
        (top.phase !== 'first_value_or_end' && top.phase !== 'comma_or_end')
      ) {
        return 'malformed';
      }
      stack.pop();
      completeValue();
      index += 1;
      continue;
    }

    if (ch === ':') {
      if (top === undefined || top.kind !== 'object' || top.phase !== 'colon') {
        return 'malformed';
      }
      top.phase = 'value';
      index += 1;
      continue;
    }

    if (ch === ',') {
      if (top === undefined || top.phase !== 'comma_or_end') {
        return 'malformed';
      }
      top.phase = top.kind === 'object' ? 'key' : 'value';
      index += 1;
      continue;
    }

    if (ch === '"') {
      const end = scanStringEnd(text, index);
      if (end < 0) return 'malformed';

      if (
        top !== undefined &&
        top.kind === 'object' &&
        (top.phase === 'first_key_or_end' || top.phase === 'key')
      ) {
        const key = decodeJsonString(text, index, end);
        if (key === undefined) return 'malformed';
        if (top.keys.has(key)) return 'duplicate';
        top.keys.add(key);
        top.phase = 'colon';
        index = end;
        continue;
      }

      if (!isExpectingValue()) return 'malformed';
      completeValue();
      index = end;
      continue;
    }

    if (!isExpectingValue()) return 'malformed';
    index += 1;
    while (index < text.length && !isPrimitiveDelimiter(text.charCodeAt(index))) {
      index += 1;
    }
    completeValue();
  }
}
