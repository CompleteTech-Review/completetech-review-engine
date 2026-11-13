import { Parser } from 'commonmark';

export const PUBLICATION_FUZZ_SEEDS = [0x399, 0x18a, 0x20261113] as const;
const fragments = [
  '<img src="https://tracker.invalid/pixel" onerror="alert(1)">',
  '<script>window.location="https://tracker.invalid"</script>',
  '<iframe\nsrc="https://tracker.invalid">inside</iframe>',
  '<!-- hidden -->',
  '<![CDATA[<img src=x>]]>',
  '<?target secret?>',
  '[label](https://tracker.invalid)',
  '![pixel](//tracker.invalid/pixel)',
  '[outer [inner]](javascript:alert(1))',
  '[label][ref]\n\n[ref]: https://tracker.invalid',
  '<https://tracker.invalid/autolink>',
  'https://tracker.invalid/bare www.tracker.invalid',
  '@octocat @org/team #123 GH-321 owner/repo#9',
  '&commat;octocat &#64;org/team',
  'pass&#x200b;word=syntheticsecret',
  'token="syntheticsecret"',
  'ghp_' + 'x'.repeat(36),
  '```html\n<img src=x> @octocat\n```',
  '`![literal](https://tracker.invalid)`',
  '\\[label](https://tracker.invalid)',
  '$$\\href{https://tracker.invalid}{label}$$',
  '\u0000\u001b[31m@octocat\u001b[0m\u202e',
  '\uE000CTRQK0\uE001',
  '\ud800 lone-high \udfff lone-low 😀 e\u0301',
  '> > > **[nested](//tracker.invalid)**',
  '<div title="unfinished',
  '![unfinished [nested](//tracker.invalid)',
  'a|b\n---|---\n@octocat|<img src=x>',
];

/** Fixed xorshift seeds make each failure independently reproducible. */
export function publicationCases(): { id: string; input: string }[] {
  const cases = fragments.map((input, index) => ({ id: `fragment-${index}`, input }));
  for (const seed of PUBLICATION_FUZZ_SEEDS) {
    let state = seed;
    const next = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state >>> 0;
    };
    for (let index = 0; index < 48; index++) {
      const pieces = Array.from(
        { length: 2 + (next() % 4) },
        () => fragments[next() % fragments.length],
      );
      cases.push({
        id: `${seed.toString(16)}-${index}`,
        input: pieces.join(index % 2 ? '\n' : ' '),
      });
    }
  }
  return cases;
}

/** Independent CommonMark AST, not the markdown-it parser used by production. */
export function activeMarkdownNodes(text: string): string[] {
  const walker = new Parser().parse(text).walker();
  const violations: string[] = [];
  let event;
  while ((event = walker.next())) {
    if (
      event.entering &&
      ['link', 'image', 'html_inline', 'html_block'].includes(event.node.type)
    ) {
      violations.push(event.node.type);
    }
  }
  return violations;
}

/** Join rendered leaves: escaped punctuation may split a credential over AST text nodes. */
export function renderedText(markdown: string): string {
  const walker = new Parser().parse(markdown).walker();
  const leaves: string[] = [];
  let event;
  while ((event = walker.next())) {
    if (event.entering && ['text', 'code', 'code_block'].includes(event.node.type)) {
      leaves.push(event.node.literal ?? '');
    } else if (
      (event.entering && ['softbreak', 'linebreak'].includes(event.node.type)) ||
      (!event.entering && ['paragraph', 'heading'].includes(event.node.type))
    ) {
      leaves.push('\n');
    }
  }
  return leaves.join('');
}

/** GFM mentions/references are not part of CommonMark; examine rendered text separately. */
export function activeReferences(text: string): boolean {
  return /@[a-z0-9][a-z0-9_.-]*|#\d+|\bGH-\d+/i.test(renderedText(text));
}
