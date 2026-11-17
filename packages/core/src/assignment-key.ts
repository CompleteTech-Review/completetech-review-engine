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
