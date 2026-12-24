import { createHash } from 'node:crypto';

export type DiffSide = 'LEFT' | 'RIGHT';

/** Structural projection of the immutable PR snapshot; authority belongs to the caller. */
export interface DiffPositionSnapshot {
  readonly owner: string;
  readonly repo: string;
  readonly pullNumber: number;
  readonly headSha: string;
  readonly diff: string;
  readonly files: readonly {
    readonly filename: string;
    readonly previousFilename?: string;
    readonly status: string;
    readonly sha: string;
    readonly additions: number;
    readonly deletions: number;
    readonly changes: number;
    readonly content: string | null;
  }[];
}

export interface DiffPosition {
  readonly path: string;
  readonly line: number;
  readonly side: DiffSide;
  readonly start_line?: number;
  readonly start_side?: DiffSide;
}

export interface DiffPositionTarget {
  readonly file: string;
  readonly headSha: string;
  /** Last line of the range, in the selected side's coordinate system. */
  readonly line?: number;
  readonly side?: DiffSide;
  readonly startLine?: number;
}

type DiffLine = { readonly hunk: number; readonly kind: 'context' | 'addition' | 'deletion' };
type Lines = Map<number, DiffLine>;
type FileLines = { LEFT: Lines; RIGHT: Lines; content: string | null };
const sha = /^[0-9a-f]{40}$/;
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0);
export const validPath = (s: string) =>
  typeof s === 'string' &&
  s.length > 0 &&
  Buffer.byteLength(s) <= 4096 &&
  !/[\p{Cc}\\"]/u.test(s) &&
  !/[\uD800-\uDFFF]/u.test(s) &&
  !s.split('/').some((part) => !part || part === '.' || part === '..');
const invalid = (): never => {
  throw new Error('Unprovable diff position');
};

/** Parse once per composed review. Any malformed or ambiguous file invalidates the index. */
function indexSnapshot(snapshot: DiffPositionSnapshot): Map<string, FileLines> {
  if (
    !sha.test(snapshot.headSha) ||
    !Array.isArray(snapshot.files) ||
    snapshot.files.length > 100 ||
    typeof snapshot.diff !== 'string' ||
    Buffer.byteLength(snapshot.diff) > 2_097_152 ||
    snapshot.diff.includes('\0') ||
    /[\uD800-\uDFFF]/u.test(snapshot.diff)
  )
    invalid();
  const files = new Map<string, DiffPositionSnapshot['files'][number]>();
  let totalBytes = 0;
  for (const inputFile of snapshot.files) {
    // Copy each entry once so subsequent checks and retained content agree.
    const file = { ...inputFile };
    if (
      !validPath(file.filename) ||
      files.has(file.filename) ||
      !sha.test(file.sha) ||
      !['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(
        file.status,
      ) ||
      (file.previousFilename !== undefined &&
        (!validPath(file.previousFilename) || !['renamed', 'copied'].includes(file.status))) ||
      (['renamed', 'copied'].includes(file.status) && !file.previousFilename) ||
      !integer(file.additions) ||
      !integer(file.deletions) ||
      !integer(file.changes) ||
      file.changes !== file.additions + file.deletions
    )
      invalid();
    if (file.status === 'removed') {
      if (file.content !== null) invalid();
    } else {
      if (
        typeof file.content !== 'string' ||
        file.content.includes('\0') ||
        /[\uD800-\uDFFF]/u.test(file.content)
      )
        invalid();
      const bytes = Buffer.from(file.content as string, 'utf8');
      totalBytes += bytes.length;
      if (
        bytes.length > 524_288 ||
        totalBytes > 4_194_304 ||
        createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== file.sha
      )
        invalid();
    }
    files.set(file.filename, file);
  }
  const result = new Map<string, FileLines>();
  const rows = snapshot.diff.split('\n');
  if (rows.at(-1) === '') rows.pop();
  let i = 0;
  while (i < rows.length) {
    const header = rows[i++]!;
    const matches = [...files.values()].filter(
      (file) =>
        header === `diff --git a/${file.previousFilename ?? file.filename} b/${file.filename}`,
    );
    if (matches.length !== 1) invalid();
    const file = matches[0]!;
    if (result.has(file.filename)) invalid();
    const lines: FileLines = { LEFT: new Map(), RIGHT: new Map(), content: file.content };
    result.set(file.filename, lines);
    const headLines = file.content?.split('\n') ?? [];
    if (headLines.at(-1) === '') headLines.pop();
    // The unchanged suffix must fit both complete files, including zero-count sides.
    const baseLineCount = headLines.length - file.additions + file.deletions;
    if (
      !integer(baseLineCount) ||
      (file.status === 'added' && (baseLineCount !== 0 || file.deletions !== 0)) ||
      (file.status === 'removed' && file.additions !== 0)
    )
      invalid();
    let oldHeader = false,
      newHeader = false,
      hunk = 0,
      additions = 0,
      deletions = 0;
    let oldEnd = 0,
      newEnd = 0;
    const metadata = new Set<string>();
    let leftEnded = false,
      rightEnded = false;
    while (i < rows.length && !rows[i]!.startsWith('diff --git ')) {
      const row = rows[i++]!;
      if (!row.startsWith('@@') && !row.startsWith('--- ') && !row.startsWith('+++ ')) {
        const key = row.startsWith('index ') ? 'index' : row.split(' ').slice(0, 2).join(' ');
        if (metadata.has(key)) invalid();
        metadata.add(key);
        if (
          (row.startsWith('new file mode ') && file.status !== 'added') ||
          (row.startsWith('deleted file mode ') && file.status !== 'removed') ||
          (row.includes('similarity index ') && !['renamed', 'copied'].includes(file.status))
        )
          invalid();
      }
      if (row.startsWith('@@')) {
        if (!oldHeader || !newHeader) invalid();
        const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/s.exec(row);
        if (!match) invalid();
        let oldLine = Number(match![1]),
          newLine = Number(match![3]);
        const oldCount = Number(match![2] ?? 1),
          newCount = Number(match![4] ?? 1);
        if (
          ![oldLine, newLine, oldCount, newCount, oldLine + oldCount, newLine + newCount].every(
            integer,
          ) ||
          (!oldLine && oldCount > 0) ||
          (!newLine && newCount > 0) ||
          oldCount + newCount === 0 ||
          oldLine - (oldCount > 0 ? 1 : 0) < oldEnd ||
          newLine - (newCount > 0 ? 1 : 0) < newEnd ||
          oldLine - (oldCount > 0 ? 1 : 0) - oldEnd !== newLine - (newCount > 0 ? 1 : 0) - newEnd
        )
          invalid();
        oldEnd = oldLine - (oldCount > 0 ? 1 : 0) + oldCount;
        newEnd = newLine - (newCount > 0 ? 1 : 0) + newCount;
        if (oldEnd > baseLineCount || newEnd > headLines.length) invalid();
        hunk++;
        let oldUsed = 0,
          newUsed = 0;
        while (oldUsed < oldCount || newUsed < newCount) {
          const text = rows[i++];
          if (text === undefined || ![' ', '+', '-'].includes(text[0]!)) invalid();
          const left = text![0] !== '+',
            right = text![0] !== '-';
          if ((left && leftEnded) || (right && rightEnded)) invalid();
          if ((left && ++oldUsed > oldCount) || (right && ++newUsed > newCount)) invalid();
          if (left) {
            if (lines.LEFT.has(oldLine)) invalid();
            lines.LEFT.set(oldLine++, { hunk, kind: right ? 'context' : 'deletion' });
          }
          if (right) {
            if (lines.RIGHT.has(newLine) || headLines[newLine - 1] !== text!.slice(1)) invalid();
            lines.RIGHT.set(newLine++, { hunk, kind: left ? 'context' : 'addition' });
          }
          if (text![0] === '+') additions++;
          if (text![0] === '-') deletions++;
          if (
            right &&
            newLine - 1 === headLines.length &&
            !file.content?.endsWith('\n') &&
            rows[i] !== '\\ No newline at end of file'
          )
            invalid();
          if (rows[i] === '\\ No newline at end of file') {
            if (left) leftEnded = true;
            if (right) rightEnded = true;
            if (right && (file.content?.endsWith('\n') || newLine - 1 !== headLines.length))
              invalid();
            i++;
          }
        }
      } else if (hunk > 0) {
        invalid();
      } else if (row.startsWith('--- ')) {
        if (
          oldHeader ||
          newHeader ||
          row !==
            `--- ${file.status === 'added' ? '/dev/null' : `a/${file.previousFilename ?? file.filename}`}`
        )
          invalid();
        oldHeader = true;
      } else if (row.startsWith('+++ ')) {
        if (
          !oldHeader ||
          newHeader ||
          row !== `+++ ${file.status === 'removed' ? '/dev/null' : `b/${file.filename}`}`
        )
          invalid();
        newHeader = true;
      } else if (row.startsWith('rename ') || row.startsWith('copy ')) {
        const kind = file.status === 'renamed' ? 'rename' : file.status === 'copied' ? 'copy' : '';
        if (
          oldHeader ||
          !kind ||
          ![`${kind} from ${file.previousFilename}`, `${kind} to ${file.filename}`].includes(row)
        )
          invalid();
      } else if (row.startsWith('index ')) {
        const match = /^index ([0-9a-f]{4,40})\.\.([0-9a-f]{4,40})(?: [0-7]{6})?$/.exec(row);
        if (
          oldHeader ||
          !match ||
          (file.status === 'removed'
            ? !/^0+$/.test(match![2]!)
            : !file.sha.startsWith(match![2]!)) ||
          (file.status === 'added' && !/^0+$/.test(match![1]!))
        )
          invalid();
      } else if (
        oldHeader ||
        !/^(?:(?:new file|deleted file|old|new) mode [0-7]{6}|(?:dis)?similarity index (?:100|[1-9]?\d)%)$/.test(
          row,
        )
      ) {
        invalid();
      }
    }
    if (
      oldHeader !== newHeader ||
      additions !== file.additions ||
      deletions !== file.deletions ||
      (leftEnded && oldEnd !== baseLineCount) ||
      (rightEnded && newEnd !== headLines.length) ||
      (file.status === 'added' && lines.LEFT.size > 0) ||
      (file.status === 'removed' && lines.RIGHT.size > 0)
    )
      invalid();
  }
  if (result.size !== files.size) invalid();
  return result;
}

/**
 * Build a fail-closed resolver bound to one repository, PR and reviewed head SHA.
 * Unsupported quoting/binary patches, absent diffs and cross-hunk ranges return null.
 * No line shifting, path guessing or fallback to line one is permitted.
 */
export function createDiffPositionResolver(
  snapshot: DiffPositionSnapshot | undefined,
  reviewed: {
    readonly repository: string;
    readonly pullRequestNumber: number;
    readonly headSha: string;
  },
): ((target: DiffPositionTarget) => DiffPosition | null) & {
  contentFor(path: string): string | null;
} {
  const unavailable = Object.assign(() => null, { contentFor: () => null });
  let index: Map<string, FileLines>;
  const reviewedHeadSha = reviewed.headSha;
  try {
    if (
      !snapshot ||
      snapshot.headSha !== reviewedHeadSha ||
      !sha.test(reviewedHeadSha) ||
      `${snapshot.owner}/${snapshot.repo}` !== reviewed.repository ||
      !Number.isSafeInteger(snapshot.pullNumber) ||
      snapshot.pullNumber < 1 ||
      snapshot.pullNumber !== reviewed.pullRequestNumber
    )
      return unavailable;
    index = indexSnapshot(snapshot);
  } catch {
    return unavailable;
  }
  const resolve = (target: DiffPositionTarget): DiffPosition | null => {
    if (!target || typeof target !== 'object') return null;
    const path = target.file;
    const side = target.side === undefined ? 'RIGHT' : target.side;
    const end = target.line;
    const start = target.startLine === undefined ? end : target.startLine;
    if (
      target.headSha !== reviewedHeadSha ||
      (side !== 'LEFT' && side !== 'RIGHT') ||
      end === undefined ||
      start === undefined ||
      !integer(end) ||
      !integer(start) ||
      start < 1 ||
      end < start
    )
      return null;
    const lines = index.get(path)?.[side];
    const first = lines?.get(start),
      last = lines?.get(end);
    const hunk = first?.hunk;
    if (
      hunk === undefined ||
      end - start >= (lines?.size ?? 0) ||
      (side === 'LEFT' && (first?.kind !== 'deletion' || last?.kind !== 'deletion'))
    )
      return null;
    for (let line = start; line <= end; line++) if (lines?.get(line)?.hunk !== hunk) return null;
    return {
      path,
      line: end,
      side,
      ...(start < end ? { start_line: start, start_side: side } : {}),
    };
  };
  return Object.assign(resolve, { contentFor: (path: string) => index.get(path)?.content ?? null });
}
