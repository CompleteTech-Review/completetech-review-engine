import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const light = css.match(/^:root\s*\{([^}]*)\}/)?.[1];
const dark = css.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/)?.[1];

function color(block: string | undefined, name: string): string {
  const value = block?.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})\\s*;`, 'i'))?.[1];
  if (!value) throw new Error(`Missing ${name} color`);
  return value;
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

describe('existing public shell colors', () => {
  it.each([
    ['light', light],
    ['dark', dark],
  ])('%s foregrounds on paper meet 4.5:1', (_theme, block) => {
    for (const foreground of ['ink', 'muted', 'accent']) {
      expect(
        contrast(color(block, foreground), color(block, 'paper')),
        foreground,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
