import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const names = ['ink', 'paper', 'accent', 'muted'] as const;
const themeCondition =
  /^\([ \t\n\r\f]*prefers-color-scheme[ \t\n\r\f]*:[ \t\n\r\f]*(dark|light)[ \t\n\r\f]*\)$/i;
type Theme = 'light' | 'dark';

function isTrackedProperty(property: string): boolean {
  return names.some((name) => property === `--${name}`);
}

// Restrict the baseline to root declarations with known theme conditions. Reject
// other forms rather than silently measuring a value that might not win.
function colors(source: string, theme: Theme): Record<string, string> {
  const root = postcss.parse(source);
  const winners = new Map<string, { value: string; important: boolean }>();
  root.walkAtRules((atRule) => {
    // PostCSS stops reading the at-rule name at the first backslash.
    const { input, start } = atRule.source!;
    if (input.css[start!.offset + 1 + atRule.name.length] === '\\') {
      throw new Error('CSS escapes in at-rule names are not supported by the contrast baseline');
    }
    const name = atRule.name.toLowerCase();
    if (name === 'import') {
      throw new Error('Imports are not supported by the contrast baseline');
    }
    if (name === 'namespace') {
      throw new Error('Namespaces are not supported by the contrast baseline');
    }
    if (name === 'property' && (isTrackedProperty(atRule.params) || atRule.params.includes('\\'))) {
      throw new Error('Property registration is not supported for contrast colors');
    }
  });
  root.walkDecls((decl) => {
    // PostCSS strips legacy * and _ prefixes from declaration names.
    if (/[*_]$/.test(decl.raws.before ?? '')) return;
    if (decl.prop.includes('\\')) {
      throw new Error('CSS escapes in property names are not supported by the contrast baseline');
    }
    if (!isTrackedProperty(decl.prop)) return;
    // PostCSS can keep stray tokens such as a misplaced ! in the separator.
    const separator = decl.raws.between?.replace(/\/\*.*?\*\//gs, '');
    if (!separator || !/^[ \t\n\r\f]*:[ \t\n\r\f]*$/.test(separator)) {
      throw new Error(`Invalid declaration for ${decl.prop}`);
    }
    // An escaped !important can change priority without appearing in decl.important.
    if (decl.value.includes('\\')) {
      throw new Error(
        'CSS escapes in color declarations are not supported by the contrast baseline',
      );
    }
    const rule = decl.parent;
    if (rule?.type !== 'rule' || rule.selector !== ':root') {
      throw new Error(`Unsupported selector for ${decl.prop}`);
    }
    const container = rule.parent;
    let applies = container?.type === 'root';
    if (
      container?.type === 'atrule' &&
      container.name.toLowerCase() === 'media' &&
      container.parent?.type === 'root'
    ) {
      const match = container.params.match(themeCondition);
      if (!match) throw new Error(`Unsupported media condition for ${decl.prop}`);
      applies = match[1]!.toLowerCase() === theme;
    } else if (!applies) {
      throw new Error(`Unsupported context for ${decl.prop}`);
    }
    if (!applies) return;
    const previous = winners.get(decl.prop);
    if (!previous?.important || decl.important) {
      winners.set(decl.prop, { value: decl.value, important: !!decl.important });
    }
  });
  return Object.fromEntries(
    names.map((name) => {
      const value = winners
        .get(`--${name}`)
        ?.value.match(/^[ \t\n\r\f]*(#[0-9a-fA-F]{6})[ \t\n\r\f]*$/)?.[1];
      if (!value) throw new Error(`Missing or unsupported ${name} color`);
      return [name, value];
    }),
  );
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrast(a: string, b: string): number {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

describe('contrast baseline parser', () => {
  const fixture = `
    :root {
      --ink: #111111;
      --paper: #ffffff;
      --accent: #224488;
      --muted: #555555;
    }

    @media (prefers-color-scheme: dark) {
      :root {
        --ink: #eeeeee;
        --paper: #111111;
        --accent: #aabbff;
        --muted: #bbbbbb;
      }
    }
  `;

  it('uses later declarations in the same rule and later theme rules', () => {
    const sameRule = fixture.replace('--muted: #bbbbbb;', '--muted: #bbbbbb; --muted: #111111;');
    const laterRule = `${fixture}\n@media (prefers-color-scheme: dark) { :root { --accent: #111111; } }`;
    expect(contrast(colors(sameRule, 'dark').muted!, colors(sameRule, 'dark').paper!)).toBeLessThan(
      4.5,
    );
    expect(
      contrast(colors(laterRule, 'dark').accent!, colors(laterRule, 'dark').paper!),
    ).toBeLessThan(4.5);
    expect(colors(laterRule, 'light').accent).toBe(colors(fixture, 'light').accent);
  });

  it('ignores declarations inside comments', () => {
    const changed = fixture.replace(
      '--muted: #bbbbbb;',
      '/* Previous muted; --muted: #bbbbbb; */ --muted: #111111;',
    );
    expect(contrast(colors(changed, 'dark').muted!, colors(changed, 'dark').paper!)).toBeLessThan(
      4.5,
    );
  });

  it('rejects unexpected tokens before a tracked declaration colon', () => {
    const changed = fixture.replace('--accent: #aabbff;', '--accent !: #aabbff;');
    expect(() => colors(changed, 'dark')).toThrow('Invalid declaration for --accent');
  });

  it.each([
    '--accent: #aabbff /* dark accent */;',
    '--accent /* !: */ : /* color */ #aabbff /* dark accent */ !important;',
  ])('accepts comments around the colon and color in %s', (declaration) => {
    const changed = fixture.replace('--accent: #aabbff;', declaration);
    expect(colors(changed, 'dark').accent).toBe('#aabbff');
  });

  it('respects importance and falls back to light declarations', () => {
    const changed = `${fixture}\n:root { --ink: #FFFFFF !important; --ink: #000000; }`;
    expect(colors(changed, 'dark').ink).toBe('#FFFFFF');
    expect(colors(fixture.replace('--accent: #aabbff;', ''), 'dark').accent).toBe('#224488');
  });

  it('treats custom property names as case-sensitive and accepts uppercase hex', () => {
    expect(() => colors(fixture.replaceAll('--accent:', '--Accent:'), 'dark')).toThrow(
      'accent color',
    );
    expect(() => colors(fixture.replaceAll('--accent:', '--other--accent:'), 'dark')).toThrow(
      'accent color',
    );
    expect(colors(fixture.replace('--accent: #aabbff;', '--accent: #AABBFF;'), 'dark').accent).toBe(
      '#AABBFF',
    );
  });

  it('rejects unsupported cascade contexts and values instead of passing stale colors', () => {
    expect(() => colors(`${fixture}\nbody { --muted: #111111; }`, 'dark')).toThrow(
      'Unsupported selector',
    );
    expect(() =>
      colors(`${fixture}\n@media (min-width: 1px) { :root { --muted: #111111; } }`, 'dark'),
    ).toThrow('Unsupported media');
    expect(() => colors(`${fixture}\n:root { --muted: red; }`, 'dark')).toThrow('muted color');
  });

  it.each([String.raw`--\61 ccent`, String.raw`\2d-acc\65 nt`, String.raw`--accen\74 `])(
    'rejects an escaped property name %s before resolving the cascade',
    (property) => {
      const changed = `${fixture}\n:root { ${property}: #ffffff; }`;
      expect(() => colors(changed, 'light')).toThrow('CSS escapes in property names');
    },
  );

  it.each([
    ['@import', 'Imports'],
    ['@IMPORT', 'Imports'],
    ['@iMpOrT', 'Imports'],
    [String.raw`@im\70 ort`, 'CSS escapes in at-rule names'],
    [String.raw`@\69 mport`, 'At-rule without name'],
  ])('rejects the import spelling %s', (atRule, error) => {
    expect(() => colors(`${atRule} "other.css";\n${fixture}`, 'light')).toThrow(error);
  });

  it('uses dark declarations in a case-insensitive media rule', () => {
    const changed = `${fixture}\n@MEDIA (PREFERS-COLOR-SCHEME: DARK) { :root { --accent: #FFFFFF; } }`;
    expect(colors(changed, 'dark').accent).toBe('#FFFFFF');
    expect(colors(changed, 'light').accent).toBe(colors(fixture, 'light').accent);
  });

  it('rejects an escaped priority that could override an important color', () => {
    const changed = String.raw`${fixture}
      :root { --accent: #224488 !important; --accent: #ffffff !\69mportant; }`;
    expect(() => colors(changed, 'light')).toThrow('CSS escapes in color declarations');
  });

  it.each(['--accent', String.raw`--\61 ccent`])(
    'rejects registration of the contrast property %s',
    (property) => {
      const changed = `${fixture}
        @PROPERTY ${property} { syntax: '<length>'; inherits: false; initial-value: 0px; }`;
      expect(() => colors(changed, 'light')).toThrow('Property registration');
    },
  );

  it('rejects namespace declarations that can change root selector matching', () => {
    expect(() => colors(`@NAMESPACE "urn:example";\n${fixture}`, 'light')).toThrow('Namespaces');
  });

  it('ignores legacy declaration prefixes that PostCSS removes from property names', () => {
    const changed = `${fixture}\n:root { *--accent: #ffffff; _--accent: #ffffff; }`;
    expect(colors(changed, 'light').accent).toBe(colors(fixture, 'light').accent);
  });

  it('uses CSS whitespace when recognizing selectors, media conditions, and values', () => {
    expect(() => colors(`${fixture}\n:root\u00a0{ --accent: #ffffff; }`, 'light')).toThrow(
      'Unsupported selector',
    );
    expect(() =>
      colors(
        `${fixture}\n@media (prefers-color-scheme:\u00a0dark) { :root { --accent: #ffffff; } }`,
        'dark',
      ),
    ).toThrow('Unsupported media');
    expect(() => colors(`${fixture}\n:root { --accent: #ffffff\u00a0; }`, 'light')).toThrow(
      'accent color',
    );
  });
});

describe('existing public shell colors', () => {
  it.each(['light', 'dark'] as const)('%s foregrounds on paper meet 4.5:1', (theme) => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    const values = colors(css, theme);
    for (const foreground of ['ink', 'muted', 'accent']) {
      expect(contrast(values[foreground]!, values.paper!), foreground).toBeGreaterThanOrEqual(4.5);
    }
  });
});
