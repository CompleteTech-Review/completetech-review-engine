/** Return the interior span of an assignment key that exceeds the parser's flank limit. */
export function overlongAssignmentKeySpan(
  input: string,
  keyStart: number,
  keyLength: number,
  markerStart: number,
  markerLength: number,
): { start: number; end: number } | undefined {
  let start = keyStart;
  let end = start + keyLength;
  let separator = end;
  while (separator < input.length && /\s/.test(input[separator]!)) separator++;
  const quote = input[separator];
  if (quote === '"' || quote === "'") {
    let opener = start - 1;
    while (opener >= 0 && /\s/.test(input[opener]!)) opener--;
    if (input[opener] === quote) {
      // Include padding inside the quotes in the private replacement span.
      start = opener + 1;
      end = separator++;
      while (separator < input.length && /\s/.test(input[separator]!)) separator++;
    }
  }
  const markerEnd = markerStart + markerLength;
  if (markerStart - start <= 500 && end - markerEnd <= 500) return;
  if (input[separator] === ':' || input[separator] === '=') return { start, end };
}

// Consume only the opening quote so a quote that ends one candidate can also
// begin the next. Each scan stops at the next matching quote or line break.
const QUOTED_ASSIGNMENT_KEY =
  /(?="([^"\r\n]*)"[^"\r\n:=]{0,500}\s*[:=]|'([^'\r\n]*)'[^'\r\n:=]{0,500}\s*[:=])["']/g;

export function* overlongQuotedAssignmentKeySpans(input: string, marker: RegExp) {
  for (const match of input.matchAll(QUOTED_ASSIGNMENT_KEY)) {
    const body = (match[1] ?? match[2])!;
    if (body.length <= 500) continue;
    const credential = marker.exec(body);
    if (!credential) continue;
    const start = match.index + 1;
    if (credential.index > 500 || body.length - credential.index - credential[0].length > 500) {
      yield { start, end: start + body.length };
    }
  }
}

// A semicolon attached to a value remains part of that value unless it
// introduces a complete next field. Bound the name and accept the same
// whitespace that the scalar assignment grammar accepts.
const NEXT_SEMICOLON_FIELD = String.raw`;\s*(?:\uE000CTRQK\d{1,8}\uE001|(?:[A-Za-z0-9_.-]{1,1100}|"[^"\r\n]{1,1100}"|'[^'\r\n]{1,1100}')\s*[:=])`;
const VALUE_SUFFIX_CHARACTER = String.raw`(?:(?!${NEXT_SEMICOLON_FIELD})[^,\s}])`;

export const QUOTED_ASSIGNMENT_VALUE = String.raw`(?:"(?:[^"\\]|\\.)*"${VALUE_SUFFIX_CHARACTER}*|'(?:[^'\\]|\\.)*'${VALUE_SUFFIX_CHARACTER}*|${VALUE_SUFFIX_CHARACTER}+)`;
