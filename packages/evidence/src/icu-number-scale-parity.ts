/** Offline comparison of effective numeric scaling in parsed ICU number skeletons. */

import {
  compareIcuFormatStyleParity,
  type IcuFormatStyleArgument,
  type IcuFormatStyleParityInput,
} from './icu-format-style-parity.js';
import type { FormatJsSourceLocation } from './formatjs-placeholder-parity.js';

export const ICU_NUMBER_SCALE_PARITY_VERSION = '1.0.0';

export interface IcuNumberScaleDiagnostic {
  readonly code: 'scale-changed' | 'scale-metadata-inconclusive';
  readonly messageId: string;
  readonly sourceLocation: FormatJsSourceLocation;
  readonly targetLocation: FormatJsSourceLocation;
  readonly argument: string;
  readonly path: readonly string[];
  readonly sourceScale?: string;
  readonly targetScale?: string;
  readonly side?: 'source' | 'target';
}

export interface IcuNumberScaleParityResult {
  readonly targetLocale: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly IcuNumberScaleDiagnostic[];
}

type Scale = { readonly value?: bigint; readonly decimals: number; readonly unsupported: boolean };
type Occurrence = {
  readonly name: string;
  readonly path: readonly string[];
  readonly scale: Scale;
};

function decimal(value: string): { value: bigint; decimals: number } | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return undefined;
  const fraction = match[2] ?? '';
  const digits = `${match[1]}${fraction}`.replace(/^0+(?=\d)/, '');
  let integer = BigInt(digits);
  let decimals = fraction.length;
  if (integer <= 0n || decimals > 18) return undefined;
  while (decimals > 0 && integer % 10n === 0n) {
    integer /= 10n;
    decimals--;
  }
  return { value: integer, decimals };
}

function scaleFor(argument: IcuFormatStyleArgument): Scale {
  if (argument.kind !== 'number') return { value: 1n, decimals: 0, unsupported: false };
  if (argument.formatting?.status === 'unavailable') return { decimals: 0, unsupported: true };
  if (argument.formatting === undefined) return { value: 1n, decimals: 0, unsupported: false };
  const skeleton = argument.formatting.skeleton;
  if (skeleton === undefined) return { value: 1n, decimals: 0, unsupported: false };
  let value = 1n;
  let decimals = 0;
  let explicit = false;
  let unitScale = false;
  for (const token of skeleton
    .trim()
    .replace(/^::\s*/, '')
    .split(/\s+/)
    .filter(Boolean)) {
    if (token === 'percent' || token === 'permille') {
      if (unitScale) return { decimals: 0, unsupported: true };
      value *= token === 'percent' ? 100n : 1000n;
      unitScale = true;
      continue;
    }
    if (token.startsWith('scale/')) {
      if (explicit) return { decimals: 0, unsupported: true };
      const parsed = decimal(token.slice('scale/'.length));
      if (!parsed) return { decimals: 0, unsupported: true };
      value *= parsed.value;
      decimals += parsed.decimals;
      explicit = true;
    }
  }
  while (decimals > 0 && value % 10n === 0n) {
    value /= 10n;
    decimals--;
  }
  return { value, decimals, unsupported: false };
}

function collect(args: readonly IcuFormatStyleArgument[], path: readonly string[]): Occurrence[] {
  const found: Occurrence[] = [];
  for (const argument of args) {
    if (argument.kind === 'number')
      found.push({ name: argument.name, path, scale: scaleFor(argument) });
    for (const branch of argument.branches ?? [])
      found.push(...collect(branch.arguments, [...path, argument.name, branch.selector]));
  }
  return found;
}

function key(item: Occurrence): string {
  return JSON.stringify([item.name, item.path]);
}

function sameScale(a: Scale, b: Scale): boolean {
  return a.unsupported === b.unsupported && a.value === b.value && a.decimals === b.decimals;
}

function display(scale: Scale): string {
  if (!scale.decimals) return scale.value!.toString();
  const digits = scale.value!.toString().padStart(scale.decimals + 1, '0');
  const split = digits.length - scale.decimals;
  return `${digits.slice(0, split)}.${digits.slice(split)}`;
}

/** Compares number scales at matching message, argument, and selector paths. */
export function compareIcuNumberScaleParity(
  input: IcuFormatStyleParityInput,
): IcuNumberScaleParityResult {
  // Reuse the established input bounds and structural validation for observations and locations.
  compareIcuFormatStyleParity(input);
  const source = new Map(input.source.map((item) => [item.id, item]));
  const target = new Map(input.target.map((item) => [item.id, item]));
  const diagnostics: IcuNumberScaleDiagnostic[] = [];
  for (const id of [...input.requiredMessageIds].sort()) {
    const s = source.get(id);
    const t = target.get(id);
    if (!s || !t || s.status !== 'parsed' || t.status !== 'parsed') continue;
    const left = collect(s.arguments ?? [], []);
    const right = collect(t.arguments ?? [], []);
    const keys = [...new Set([...left.map(key), ...right.map(key)])].sort();
    for (const matchKey of keys) {
      const a = left.filter((item) => key(item) === matchKey);
      const b = right.filter((item) => key(item) === matchKey);
      const remainingTarget = [...b];
      const unmatchedSource: Occurrence[] = [];
      for (const occurrence of a) {
        const exact = remainingTarget.findIndex((candidate) =>
          sameScale(occurrence.scale, candidate.scale),
        );
        if (exact >= 0) remainingTarget.splice(exact, 1);
        else unmatchedSource.push(occurrence);
      }
      for (let i = 0; i < Math.min(unmatchedSource.length, remainingTarget.length); i++) {
        const sourceOccurrence = unmatchedSource[i]!;
        const targetOccurrence = remainingTarget[i]!;
        const sourceScale = sourceOccurrence.scale;
        const targetScale = targetOccurrence.scale;
        if (sourceScale.unsupported || targetScale.unsupported) {
          diagnostics.push({
            code: 'scale-metadata-inconclusive',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sourceOccurrence.name,
            path: sourceOccurrence.path,
            ...(sourceScale.unsupported
              ? { side: 'source' as const }
              : { side: 'target' as const }),
          });
        } else if (
          sourceScale.value !== targetScale.value ||
          sourceScale.decimals !== targetScale.decimals
        ) {
          diagnostics.push({
            code: 'scale-changed',
            messageId: id,
            sourceLocation: s.location,
            targetLocation: t.location,
            argument: sourceOccurrence.name,
            path: sourceOccurrence.path,
            sourceScale: display(sourceScale),
            targetScale: display(targetScale),
          });
        }
      }
    }
  }
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  diagnostics.sort(
    (a, b) =>
      compare(a.messageId, b.messageId) ||
      compare(JSON.stringify(a.path), JSON.stringify(b.path)) ||
      compare(a.argument, b.argument),
  );
  return {
    targetLocale: input.targetLocale,
    validatorVersion: ICU_NUMBER_SCALE_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
