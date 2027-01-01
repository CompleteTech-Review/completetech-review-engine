#!/usr/bin/env node
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScopingCorpus } from './scoping-corpus.js';
import { compareScopingReleases } from './scope-release-comparison.js';
import type { ScopingReplay } from './scoping-score.js';
import type { ScopeReleaseTolerance } from './scope-release-comparison.js';

const MAX_BYTES = 1024 * 1024;
const OPTIONS = new Set([
  '--corpus',
  '--baseline',
  '--candidate',
  '--tolerance',
  '--baseline-release',
  '--candidate-release',
  '--rubric-id',
]);

async function readJson(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error();
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > MAX_BYTES) throw new Error();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
  } finally {
    await file.close();
  }
}

function parseArguments(argv: readonly string[]) {
  if (argv.length !== OPTIONS.size * 2) throw new Error();
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key || !OPTIONS.has(key) || values.has(key) || !value || value.length > 4096)
      throw new Error();
    values.set(key, value);
  }
  for (const key of OPTIONS) if (!values.has(key)) throw new Error();
  return values;
}

function labelsByCase(
  corpus: Awaited<ReturnType<typeof loadScopingCorpus>>,
  baseline: ScopingReplay,
  candidate: ScopingReplay,
) {
  const baselineCases = new Map(baseline.cases.map((item) => [item.caseId, item]));
  const candidateCases = new Map(candidate.cases.map((item) => [item.caseId, item]));
  return corpus.cases.map((item) => {
    const before = baselineCases.get(item.id);
    const after = candidateCases.get(item.id);
    const complete = (record: ScopingReplay['cases'][number] | undefined) =>
      !!record &&
      record.completed &&
      record.rounds !== null &&
      record.requirements.length === item.requirements.length &&
      record.contradictions.length === item.contradictions.length;
    const comparable = complete(before) && complete(after);
    const changes = (kind: 'requirements' | 'contradictions') => {
      if (!comparable) return { gained: [] as string[], lost: [] as string[] };
      const beforeItems = new Map(
        (before?.[kind] ?? []).map((entry) => [
          kind === 'requirements'
            ? (entry as ScopingReplay['cases'][number]['requirements'][number]).requirementId
            : (entry as ScopingReplay['cases'][number]['contradictions'][number]).contradictionId,
          kind === 'requirements'
            ? (entry as ScopingReplay['cases'][number]['requirements'][number]).covered
            : (entry as ScopingReplay['cases'][number]['contradictions'][number]).caught,
        ]),
      );
      const afterItems = new Map(
        (after?.[kind] ?? []).map((entry) => [
          kind === 'requirements'
            ? (entry as ScopingReplay['cases'][number]['requirements'][number]).requirementId
            : (entry as ScopingReplay['cases'][number]['contradictions'][number]).contradictionId,
          kind === 'requirements'
            ? (entry as ScopingReplay['cases'][number]['requirements'][number]).covered
            : (entry as ScopingReplay['cases'][number]['contradictions'][number]).caught,
        ]),
      );
      const gained: string[] = [];
      const lost: string[] = [];
      for (const [id, value] of afterItems) {
        const old = beforeItems.get(id);
        if (old === false && value === true) gained.push(id);
        if (old === true && value === false) lost.push(id);
      }
      return { gained, lost };
    };
    return {
      caseId: item.id,
      requirementCoverage: changes('requirements'),
      contradictionsCaught: changes('contradictions'),
    };
  });
}

export async function scopeReleaseGateMain(
  argv: readonly string[],
  output: (text: string) => void,
): Promise<number> {
  try {
    const args = parseArguments(argv);
    const corpus = await loadScopingCorpus(args.get('--corpus')!);
    const baseline = (await readJson(args.get('--baseline')!)) as ScopingReplay;
    const candidate = (await readJson(args.get('--candidate')!)) as ScopingReplay;
    const tolerance = (await readJson(args.get('--tolerance')!)) as ScopeReleaseTolerance;
    const comparison = compareScopingReleases({
      baselineRelease: args.get('--baseline-release')!,
      candidateRelease: args.get('--candidate-release')!,
      rubricId: args.get('--rubric-id')!,
      corpus,
      baseline,
      candidate,
      tolerance,
    });
    const report = { ...comparison, caseBreakdown: labelsByCase(corpus, baseline, candidate) };
    output(`${JSON.stringify(report, null, 2)}\n`);
    return report.result === 'within-tolerance' ? 0 : 1;
  } catch {
    output(`${JSON.stringify({ version: 1, status: 'invalid-input-or-execution-failure' })}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await scopeReleaseGateMain(process.argv.slice(2), (text) =>
    process.stdout.write(text),
  );
}
