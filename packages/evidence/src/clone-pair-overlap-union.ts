import { repositoryRelativePath, type LineRange } from './changed-lines.js';
import { CLONE_BLOCK_MAX_PAIRS, type CloneBlock, type ClonePair } from './clone-block-evidence.js';
import type { correlateJscpdReportPairs } from './jscpd-report-pairs.js';
import { assertProvenance, NormalizationError } from './sarif.js';

type Inventory = ReturnType<typeof correlateJscpdReportPairs> & { readonly complete: boolean };

interface SideChange {
  readonly path: string;
  readonly baseLines: number;
  readonly headLines: number;
  readonly change: number;
}

interface Examples {
  readonly baseExample: ClonePair;
  readonly headExample: ClonePair;
}

interface Group {
  readonly example: ClonePair;
  readonly first: LineRange[];
  readonly second: LineRange[];
}

function block(value: CloneBlock): CloneBlock {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  const { path, start, end } = value;
  if (
    typeof path !== 'string' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start
  )
    throw new NormalizationError('invalid_input');
  return { path: repositoryRelativePath(path, 'invalid_input'), start, end };
}

function comparePath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRange(a: LineRange, b: LineRange): number {
  return a.start - b.start || a.end - b.end;
}

function groupPairs(diagnostics: readonly ClonePair[]): Map<string, Group> {
  if (!Array.isArray(diagnostics)) throw new NormalizationError('invalid_input');
  const count = diagnostics.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > CLONE_BLOCK_MAX_PAIRS) throw new NormalizationError('size_limit');

  const pairs: ClonePair[] = [];
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(diagnostics, i)) throw new NormalizationError('invalid_input');
    const pair = diagnostics[i];
    if (!pair || typeof pair !== 'object' || Array.isArray(pair))
      throw new NormalizationError('invalid_input');
    let first = block(pair.first);
    let second = block(pair.second);
    if ((comparePath(first.path, second.path) || compareRange(first, second)) > 0)
      [first, second] = [second, first];
    pairs.push({ first, second });
  }

  // Order groups by both paths and keep the first actual report as the example.
  pairs.sort(
    (a, b) =>
      comparePath(a.first.path, b.first.path) ||
      comparePath(a.second.path, b.second.path) ||
      compareRange(a.first, b.first) ||
      compareRange(a.second, b.second),
  );
  const groups = new Map<string, Group>();
  for (const pair of pairs) {
    const { first, second } = pair;
    const key = JSON.stringify([first.path, second.path]);
    let group = groups.get(key);
    if (!group) {
      group = { example: pair, first: [], second: [] };
      groups.set(key, group);
    }
    group.first.push(first);
    if (first.path === second.path) group.first.push(second);
    else group.second.push(second);
  }
  return groups;
}

// Only the part beyond the covered prefix of each interval contributes.
// Subtract before adding so even MAX_SAFE_INTEGER endpoints remain exact.
function unionLines(ranges: LineRange[]): number {
  let total = 0;
  let lastEnd = 0;
  for (const { start, end } of ranges.sort(compareRange)) {
    if (end <= lastEnd) continue;
    total += end - Math.max(lastEnd, start - 1);
    lastEnd = end;
  }
  return total;
}

function side(path: string, base: LineRange[], head: LineRange[]): SideChange {
  const baseLines = unionLines(base);
  const headLines = unionLines(head);
  return { path, baseLines, headLines, change: headLines - baseLines };
}

function checkEvidence({ tool, source, evidenceLevel }: Inventory): void {
  if (
    !tool ||
    tool.name !== 'jscpd' ||
    tool.tier !== 0 ||
    !(
      (source === 'static_tool' && evidenceLevel === 'static_tool') ||
      (source === 'model' && evidenceLevel === 'model_inferred')
    )
  )
    throw new NormalizationError('invalid_provenance');
  assertProvenance({ toolName: tool.name, toolVersion: tool.version, tier: tool.tier });
}

/** Compare full spans for file pairs retained in both reviewed jscpd projections. */
export function compareClonePairOverlapUnion(
  base: Inventory | undefined,
  head: Inventory | undefined,
) {
  if (base?.complete !== true || head?.complete !== true)
    return {
      status: 'incomplete',
      source: null,
      evidenceLevel: null,
      tool: null,
      pairs: [],
      sameFile: [],
    } as const;
  checkEvidence(base);
  checkEvidence(head);
  if (base.tool.version !== head.tool.version) throw new NormalizationError('invalid_provenance');

  const previous = groupPairs(base.diagnostics);
  const current = groupPairs(head.diagnostics);
  const pairs: (Examples & { readonly first: SideChange; readonly second: SideChange })[] = [];
  const sameFile: (Examples & SideChange)[] = [];
  for (const [key, after] of current) {
    const before = previous.get(key);
    if (!before) continue;
    const examples = { baseExample: before.example, headExample: after.example };
    const { first, second } = after.example;
    const firstChange = side(first.path, before.first, after.first);
    if (first.path === second.path) sameFile.push({ ...firstChange, ...examples });
    else
      pairs.push({
        first: firstChange,
        second: side(second.path, before.second, after.second),
        ...examples,
      });
  }

  const executed = base.source === 'static_tool' && head.source === 'static_tool';
  return {
    status: 'complete',
    source: executed ? 'static_tool' : 'model',
    evidenceLevel: executed ? 'static_tool' : 'model_inferred',
    tool: { name: 'jscpd', version: head.tool.version, tier: 0 },
    pairs,
    sameFile,
  } as const;
}
