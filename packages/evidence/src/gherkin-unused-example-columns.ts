/** Offline comparison of explicitly used Scenario Outline example columns. */
export const GHERKIN_UNUSED_EXAMPLE_COLUMNS_VERSION = '1.0.0';

export type GherkinPlaceholderUseLocation = 'outline_name' | 'step' | 'data_table' | 'doc_string';

export interface GherkinPlaceholderUse {
  readonly line: number;
  readonly location: GherkinPlaceholderUseLocation;
  /** Caller-identified placeholders only; literal angle-bracket text is ignored. */
  readonly placeholders: readonly string[];
}

export interface GherkinExampleColumn {
  readonly name: string;
  readonly line: number;
  readonly columnIndex: number;
}

export interface GherkinExampleColumnBlock {
  /** Caller-normalized identities stable across the compared revisions. */
  readonly scenarioIdentity: string;
  readonly examplesIdentity: string;
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly headers: readonly GherkinExampleColumn[];
  readonly uses: readonly GherkinPlaceholderUse[];
}

export interface GherkinUnusedExampleColumn {
  readonly scenarioIdentity: string;
  readonly examplesIdentity: string;
  readonly path: string;
  readonly outlineLine: number;
  readonly examplesLine: number;
  readonly scenario: string;
  readonly examplesName?: string;
  readonly column: string;
  readonly headerLine: number;
  readonly columnIndex: number;
  readonly evidenceLevel: 'model_inferred';
}

const LIMIT = 10_000;
const INVALID_INPUT = 'Invalid gherkin unused example columns input';
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const pathValid = (value: unknown): value is string =>
  text(value, 512) && /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validLine = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;
const useLocations = new Set<GherkinPlaceholderUseLocation>([
  'outline_name',
  'step',
  'data_table',
  'doc_string',
]);
const identity = (block: GherkinExampleColumnBlock) =>
  JSON.stringify([block.scenarioIdentity, block.examplesIdentity]);

/** Reports previously used headers that remain in a retained Examples block but have no head use. */
export function detectGherkinUnusedExampleColumns(input: {
  readonly previous: readonly GherkinExampleColumnBlock[];
  readonly head: readonly GherkinExampleColumnBlock[];
}) {
  if (
    !input ||
    !Array.isArray(input.previous) ||
    !Array.isArray(input.head) ||
    input.previous.length > LIMIT ||
    input.head.length > LIMIT
  )
    throw new Error(INVALID_INPUT);

  const previous = validateBlocks(input.previous);
  const head = validateBlocks(input.head);
  const previousByIdentity = new Map(previous.map((block) => [identity(block), block]));
  const unused: GherkinUnusedExampleColumn[] = [];

  for (const current of head) {
    const prior = previousByIdentity.get(identity(current));
    if (!prior) continue;
    const previouslyUsed = new Set(prior.uses.flatMap((use) => use.placeholders));
    const currentlyUsed = new Set(current.uses.flatMap((use) => use.placeholders));
    for (const header of current.headers) {
      if (previouslyUsed.has(header.name) && !currentlyUsed.has(header.name)) {
        unused.push({
          scenarioIdentity: current.scenarioIdentity,
          examplesIdentity: current.examplesIdentity,
          path: current.path,
          outlineLine: current.outlineLine,
          examplesLine: current.examplesLine,
          scenario: current.scenario,
          ...(current.examplesName ? { examplesName: current.examplesName } : {}),
          column: header.name,
          headerLine: header.line,
          columnIndex: header.columnIndex,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  unused.sort(
    (a, b) =>
      compare(a.path, b.path) ||
      a.outlineLine - b.outlineLine ||
      a.examplesLine - b.examplesLine ||
      a.columnIndex - b.columnIndex ||
      compare(a.scenarioIdentity, b.scenarioIdentity) ||
      compare(a.examplesIdentity, b.examplesIdentity) ||
      compare(a.column, b.column),
  );
  return { version: GHERKIN_UNUSED_EXAMPLE_COLUMNS_VERSION, unused };
}

function validateBlocks(blocks: readonly GherkinExampleColumnBlock[]) {
  let headerCount = 0;
  let useCount = 0;
  let placeholderCount = 0;
  const keys = new Set<string>();
  for (const block of blocks) {
    if (
      !block ||
      typeof block !== 'object' ||
      !text(block.scenarioIdentity, 256) ||
      !text(block.examplesIdentity, 256) ||
      !pathValid(block.path) ||
      !validLine(block.outlineLine) ||
      !validLine(block.examplesLine) ||
      !text(block.scenario, 256) ||
      (block.examplesName !== undefined && typeof block.examplesName !== 'string') ||
      (typeof block.examplesName === 'string' && block.examplesName.length > 256) ||
      !Array.isArray(block.headers) ||
      !Array.isArray(block.uses)
    )
      throw new Error(INVALID_INPUT);
    const key = identity(block);
    if (keys.has(key)) throw new Error(INVALID_INPUT);
    keys.add(key);
    headerCount += block.headers.length;
    useCount += block.uses.length;
    if (headerCount > LIMIT || useCount > LIMIT) throw new Error(INVALID_INPUT);
    for (const header of block.headers) {
      if (
        !header ||
        typeof header !== 'object' ||
        !text(header.name, 128) ||
        !validLine(header.line) ||
        !Number.isSafeInteger(header.columnIndex) ||
        header.columnIndex < 0
      )
        throw new Error(INVALID_INPUT);
    }
    for (const use of block.uses) {
      if (
        !use ||
        typeof use !== 'object' ||
        !validLine(use.line) ||
        !useLocations.has(use.location) ||
        !Array.isArray(use.placeholders)
      )
        throw new Error(INVALID_INPUT);
      placeholderCount += use.placeholders.length;
      if (placeholderCount > LIMIT) throw new Error(INVALID_INPUT);
      for (const placeholder of use.placeholders) {
        if (!text(placeholder, 128)) throw new Error(INVALID_INPUT);
      }
    }
  }
  return blocks;
}
