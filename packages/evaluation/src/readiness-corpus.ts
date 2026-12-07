import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const classes = ['pass', 'advisory', 'block', 'inconclusive', 'fail_closed'] as const;
const findings = ['none', 'advisory', 'blocker', 'model_inferred_blocker'] as const;
const work = [
  'completed',
  'missing_specialist',
  'failed_specialist',
  'missing_tool',
  'failed_tool',
] as const;
const modes = ['fail_closed', 'fail_open', 'fail_closed_for_mandatory'] as const;
const events = ['APPROVE', 'COMMENT', 'REQUEST_CHANGES'] as const;
const states = [
  'approved',
  'approved_with_notes',
  'changes_requested',
  'disputed',
  'human_review',
  'incomplete',
  'failed',
] as const;
const completions = ['complete', 'awaiting_human', 'incomplete', 'failed'] as const;
const conclusions = ['success', 'failure', 'neutral', 'action_required'] as const;
const consensus = ['accepted', 'rejected', 'inconclusive'] as const;
const eventPolicies = ['comment_only', 'state_driven'] as const;

export interface ReadinessExpectation {
  readonly workflowState: (typeof states)[number];
  readonly checkConclusion: (typeof conclusions)[number];
  /** Planned dry-run event, never a claim of an actual GitHub write. */
  readonly reviewEvent: (typeof events)[number];
  readonly completion: (typeof completions)[number];
  readonly blocking: boolean;
  readonly requiresHuman: boolean;
}
export interface ReadinessCase {
  readonly id: string;
  readonly class: (typeof classes)[number];
  readonly input: {
    readonly finding: (typeof findings)[number];
    readonly requiredWork: (typeof work)[number];
    readonly consensus: readonly (typeof consensus)[number][];
    readonly failureMode: (typeof modes)[number];
    readonly reviewEventPolicy: (typeof eventPolicies)[number];
  };
  readonly expected: ReadinessExpectation;
}
export interface ReadinessCorpus {
  readonly version: 1;
  readonly profile: 'readiness-policy-v1';
  readonly provenance: 'independently-authored-synthetic';
  readonly cases: readonly ReadinessCase[];
}
export class ReadinessCorpusError extends Error {
  constructor() {
    super('Readiness corpus invalid_input');
    this.name = 'ReadinessCorpusError';
  }
}
function invalid(): never {
  throw new ReadinessCorpusError();
}
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(value).length !== keys.length ||
    keys.some((key) => !descriptors[key] || !('value' in descriptors[key]!))
  )
    invalid();
  return Object.fromEntries(keys.map((key) => [key, descriptors[key]!.value]));
}
function choice<const T extends readonly string[]>(value: unknown, options: T): T[number] {
  if (typeof value !== 'string' || !options.includes(value)) invalid();
  return value as T[number];
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid();
  return value;
}

/** Closed, small input language; no caller gateway, code, environment or provider selector. */
export function parseReadinessCorpus(value: unknown): ReadinessCorpus {
  const root = record(value, ['version', 'profile', 'provenance', 'cases']);
  if (
    root['version'] !== 1 ||
    root['profile'] !== 'readiness-policy-v1' ||
    root['provenance'] !== 'independently-authored-synthetic' ||
    !Array.isArray(root['cases']) ||
    root['cases'].length < 5 ||
    root['cases'].length > 32
  )
    invalid();
  const ids = new Set<string>();
  const cases = root['cases'].map((value): ReadinessCase => {
    const c = record(value, ['id', 'class', 'input', 'expected']);
    const id = c['id'];
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(id) || ids.has(id)) invalid();
    ids.add(id);
    const input = record(c['input'], [
      'finding',
      'requiredWork',
      'consensus',
      'failureMode',
      'reviewEventPolicy',
    ]);
    const signals = input['consensus'];
    if (!Array.isArray(signals) || signals.length > 8) invalid();
    const finding = choice(input['finding'], findings);
    if (finding === 'none' && signals.length) invalid();
    const expected = record(c['expected'], [
      'workflowState',
      'checkConclusion',
      'reviewEvent',
      'completion',
      'blocking',
      'requiresHuman',
    ]);
    return {
      id,
      class: choice(c['class'], classes),
      input: {
        finding,
        requiredWork: choice(input['requiredWork'], work),
        consensus: signals.map((signal) => choice(signal, consensus)),
        failureMode: choice(input['failureMode'], modes),
        reviewEventPolicy: choice(input['reviewEventPolicy'], eventPolicies),
      },
      expected: {
        workflowState: choice(expected['workflowState'], states),
        checkConclusion: choice(expected['checkConclusion'], conclusions),
        reviewEvent: choice(expected['reviewEvent'], events),
        completion: choice(expected['completion'], completions),
        blocking: boolean(expected['blocking']),
        requiresHuman: boolean(expected['requiresHuman']),
      },
    };
  });
  if (classes.some((category) => !cases.some((c) => c.class === category))) invalid();
  return {
    version: 1,
    profile: 'readiness-policy-v1',
    provenance: 'independently-authored-synthetic',
    cases,
  };
}

/** One explicitly selected regular UTF-8 JSON file, at most 64 KiB; no referenced files. */
export async function loadReadinessCorpus(
  path: string,
): Promise<{ corpus: ReadinessCorpus; sha256: string }> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat();
      if (!before.isFile() || before.size > 65536) invalid();
      const buffer = Buffer.alloc(65537);
      let size = 0;
      while (size < buffer.length) {
        const read = await file.read(buffer, size, buffer.length - size, null);
        if (!read.bytesRead) break;
        size += read.bytesRead;
      }
      const after = await file.stat();
      if (
        size > 65536 ||
        size !== before.size ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      )
        invalid();
      const bytes = buffer.subarray(0, size);
      const corpus = parseReadinessCorpus(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
      );
      return { corpus, sha256: createHash('sha256').update(bytes).digest('hex') };
    } finally {
      await file.close();
    }
  } catch {
    throw new ReadinessCorpusError();
  }
}
