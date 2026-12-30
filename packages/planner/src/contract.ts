import { createHash } from 'node:crypto';

/**
 * Replacement engineering contract derived from CTR-REQ-038/039/040/052.
 * The original planner specification is unavailable. This format describes an
 * operator-imported, unverified preview, never a verified generated plan or an
 * approval to create GitHub objects. Text and input limits are UTF-8 byte limits.
 */
export interface PlannerPreview {
  readonly schema: 'ctr.planner.preview/v1';
  readonly summary: string;
  readonly requirements: readonly Readonly<{
    key: string;
    statement: string;
    source: string;
    status: 'decided' | 'proposed';
  }>[];
  readonly items: readonly Readonly<{
    key: string;
    title: string;
    body: string;
    requirements: readonly string[];
  }>[];
  readonly assumptions: readonly string[];
  readonly openQuestions: readonly string[];
}

export interface ParsedPlannerPreview {
  readonly document: PlannerPreview;
  readonly canonicalJson: string;
  readonly hash: string;
}

export type PlannerInputReason = 'input' | 'size' | 'json' | 'shape' | 'references';

export class PlannerInputError extends Error {
  constructor(public readonly reason: PlannerInputReason) {
    super(`Planner input rejected: ${reason}`);
    this.name = 'PlannerInputError';
  }
}

export type PlannerCommand =
  | Readonly<{ kind: 'approve_preview' | 'dry_run'; version: number; hash: string }>
  | Readonly<{
      kind: 'answer_choices';
      choices: readonly Readonly<{ question: number; option: string }>[];
    }>
  | Readonly<{ kind: 'answer_text'; question: number; text: string }>
  | Readonly<{ kind: 'help' }>;

export const PLANNER_HELP =
  'Planner preview commands: `/approve-plan <draft-version> <sha256>` authorizes a dry run only; ' +
  '`/write <draft-version> <sha256>` posts a dry-run receipt. ' +
  '`/answer 5A 6C` and `/answer 5 <text>` are recognized, but interview regeneration is unavailable. ' +
  'No command approves non-comment GitHub writes.';

const inputLimit = 64 * 1024;
const integerLimit = 2_147_483_647;
const help: PlannerCommand = Object.freeze({ kind: 'help' });
const fail = (reason: PlannerInputReason): never => {
  throw new PlannerInputError(reason);
};

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('shape');
  const actual = Object.keys(value);
  if (actual.length !== keys.length || actual.some((key) => !keys.includes(key)))
    return fail('shape');
  return value as Record<string, unknown>;
}

function text(value: unknown, maximum: number, nonempty = true): string {
  if (
    typeof value !== 'string' ||
    Buffer.byteLength(value, 'utf8') > maximum ||
    (nonempty && value.trim().length === 0)
  )
    return fail('shape');
  return value;
}

function list(value: unknown, minimum: number, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum)
    return fail('shape');
  return value as unknown[];
}

function key(value: unknown, prefix: 'REQ' | 'TASK'): string {
  const result = text(value, 8);
  if (!new RegExp(`^${prefix}-(?:0[1-9]|[1-9][0-9]|[1-9][0-9]{2})$`).test(result))
    return fail('shape');
  return result;
}

function unique(values: readonly string[]): void {
  if (new Set(values).size !== values.length) fail('references');
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

/** Bound structural work before JSON parsing; quoted brackets are not structure. */
function checkDepth(source: string): void {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (const character of source) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === '{' || character === '[') {
      depth += 1;
      if (depth > 8) fail('shape');
    } else if (character === '}' || character === ']') depth -= 1;
  }
}

export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([name, item]) => [name, canonical(item)]),
    );
  }
  return value;
}

export function parsePreviewText(source: string): ParsedPlannerPreview {
  if (typeof source !== 'string') return fail('input');
  if (Buffer.byteLength(source, 'utf8') > inputLimit) return fail('size');
  checkDepth(source);
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch {
    return fail('json');
  }
  const value = record(parsed, [
    'schema',
    'summary',
    'requirements',
    'items',
    'assumptions',
    'openQuestions',
  ]);
  if (value.schema !== 'ctr.planner.preview/v1') return fail('shape');
  const requirements = list(value.requirements, 1, 100).map<PlannerPreview['requirements'][number]>(
    (item) => {
      const requirement = record(item, ['key', 'statement', 'source', 'status']);
      const status = requirement.status;
      if (status !== 'decided' && status !== 'proposed') return fail('shape');
      return {
        key: key(requirement.key, 'REQ'),
        statement: text(requirement.statement, 2000),
        source: text(requirement.source, 500),
        status,
      };
    },
  );
  const requirementKeys = new Set(requirements.map((item) => item.key));
  unique(requirements.map((item) => item.key));
  const items = list(value.items, 1, 50).map((item) => {
    const planned = record(item, ['key', 'title', 'body', 'requirements']);
    const references = list(planned.requirements, 1, 100).map((item) => key(item, 'REQ'));
    unique(references);
    if (references.some((reference) => !requirementKeys.has(reference))) fail('references');
    return {
      key: key(planned.key, 'TASK'),
      title: text(planned.title, 200),
      body: text(planned.body, 2000, false),
      requirements: references,
    };
  });
  unique(items.map((item) => item.key));
  const document: PlannerPreview = {
    schema: 'ctr.planner.preview/v1',
    summary: text(value.summary, 4000),
    requirements,
    items,
    assumptions: list(value.assumptions, 0, 20).map((item) => text(item, 1000)),
    openQuestions: list(value.openQuestions, 0, 20).map((item) => text(item, 1000)),
  };
  const canonicalJson = JSON.stringify(canonical(document));
  if (Buffer.byteLength(canonicalJson, 'utf8') > inputLimit) return fail('size');
  return freeze({
    document,
    canonicalJson,
    hash: createHash('sha256').update(canonicalJson, 'utf8').digest('hex'),
  });
}

/** One complete fixed-grammar command; never guess a draft version or ask a model. */
export function parsePlannerCommand(source: string): PlannerCommand {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > 2048) return help;
  const firstLine = source.split(/\r?\n/u).find((line) => line.trim().length > 0) ?? '';
  // Markdown-indented code is an example, not an instruction from the actor.
  if (/^(?: {4}| {0,3}\t)/u.test(firstLine)) return help;
  const input = source.trim();
  if (
    Array.from(input).some((character) => {
      const point = character.codePointAt(0)!;
      return point <= 31 || point === 127;
    })
  )
    return help;
  const operation = /^\/(approve-plan|write) ([1-9][0-9]{0,9}) ([a-f0-9]{64})$/u.exec(input);
  if (operation) {
    const version = Number(operation[2]);
    if (!Number.isSafeInteger(version) || version > integerLimit) return help;
    return Object.freeze({
      kind: operation[1] === 'approve-plan' ? 'approve_preview' : 'dry_run',
      version,
      hash: operation[3]!,
    });
  }
  const choices = /^\/answer ([1-9][0-9]{0,2}[A-Z](?: [1-9][0-9]{0,2}[A-Z]){0,2})$/u.exec(input);
  if (choices) {
    const answers = choices[1]!.split(' ').map((choice) => ({
      question: Number(choice.slice(0, -1)),
      option: choice.slice(-1),
    }));
    if (new Set(answers.map((answer) => answer.question)).size !== answers.length) return help;
    return freeze({ kind: 'answer_choices' as const, choices: answers });
  }
  const answer = /^\/answer ([1-9][0-9]{0,2}) ([\s\S]+)$/u.exec(input);
  if (answer && Buffer.byteLength(answer[2]!, 'utf8') <= 1000) {
    return Object.freeze({ kind: 'answer_text', question: Number(answer[1]), text: answer[2]! });
  }
  return help;
}

export function isLiveWritePermission(permission: unknown): boolean {
  return permission === 'admin' || permission === 'maintain' || permission === 'write';
}
