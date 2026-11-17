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

// A semicolon attached to a value remains part of that value unless it
// introduces a complete next field. Bound the name and accept the same
// whitespace that the scalar assignment grammar accepts.
const NEXT_SEMICOLON_FIELD = String.raw`;\s*(?:\uE000CTRQK\d{1,8}\uE001|(?:[A-Za-z0-9_.-]{1,1100}|"[^"\r\n]{1,1100}"|'[^'\r\n]{1,1100}')\s*[:=])`;
const VALUE_SUFFIX_CHARACTER = String.raw`(?:(?!${NEXT_SEMICOLON_FIELD})[^,\s}])`;

export const QUOTED_ASSIGNMENT_VALUE = String.raw`(?:"(?:[^"\\]|\\.)*"${VALUE_SUFFIX_CHARACTER}*|'(?:[^'\\]|\\.)*'${VALUE_SUFFIX_CHARACTER}*|${VALUE_SUFFIX_CHARACTER}+)`;
