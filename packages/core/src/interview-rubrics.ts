import { z } from 'zod';
import { AGENT_CATALOG } from './agent-catalog.js';
import { AgentManifestV1Schema } from './agent.js';
import specTraceRubric from './interview-rubrics/spec-trace.js';
import archGuardRubric from './interview-rubrics/arch-guard.js';
import cleanCodeRubric from './interview-rubrics/clean-code.js';
import visualGuardRubric from './interview-rubrics/visual-guard.js';
import journeyWiseRubric from './interview-rubrics/journey-wise.js';
import accessFirstRubric from './interview-rubrics/access-first.js';
import frontendForgeRubric from './interview-rubrics/frontend-forge.js';
import apiShieldRubric from './interview-rubrics/api-shield.js';
import dataGuardRubric from './interview-rubrics/data-guard.js';
import threatSentinelRubric from './interview-rubrics/threat-sentinel.js';
import trustKeeperRubric from './interview-rubrics/trust-keeper.js';
import perfLensRubric from './interview-rubrics/perf-lens.js';
import scaleArchitectRubric from './interview-rubrics/scale-architect.js';
import resilienceGuardRubric from './interview-rubrics/resilience-guard.js';
import raceWatchRubric from './interview-rubrics/race-watch.js';
import testPilotRubric from './interview-rubrics/test-pilot.js';
import platformScoutRubric from './interview-rubrics/platform-scout.js';
import pipelineGuardRubric from './interview-rubrics/pipeline-guard.js';
import infraSentryRubric from './interview-rubrics/infra-sentry.js';
import signalWatchRubric from './interview-rubrics/signal-watch.js';
import supplyShieldRubric from './interview-rubrics/supply-shield.js';
import dataStewardRubric from './interview-rubrics/data-steward.js';
import docSmithRubric from './interview-rubrics/doc-smith.js';
import localeGuardRubric from './interview-rubrics/locale-guard.js';
import policyAuditRubric from './interview-rubrics/policy-audit.js';
import modelGuardRubric from './interview-rubrics/model-guard.js';
import costWiseRubric from './interview-rubrics/cost-wise.js';
import releaseGuardRubric from './interview-rubrics/release-guard.js';
import recoveryGuardRubric from './interview-rubrics/recovery-guard.js';
import shipReadyRubric from './interview-rubrics/ship-ready.js';

// Content is plain, single-line text so it cannot change the meaning of a
// planner checkbox or its surrounding comment when rendered.
const prose = z
  .string()
  .min(1)
  .max(199)
  .refine(
    (value) =>
      value.trim() === value && !/ {2}|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}*_`~\\<>[\]&#;:]/u.test(value),
    'Expected plain single-line text',
  );
const label = z.enum(['Recommended', 'Standard practice', 'Caution']);
const choice = z.strictObject({ text: prose, label, reason: prose });
const distinct = (values: readonly string[]) =>
  new Set(values.map((value) => value.toLocaleLowerCase('en-US'))).size === values.length;
const question = z.strictObject({
  prompt: prose.refine((value) => value.endsWith('?'), 'Expected a question'),
  whyItMatters: prose,
  options: z.tuple([choice, choice, choice, choice]).superRefine((options, ctx) => {
    if (!distinct(options.map((option) => option.text)))
      ctx.addIssue({ code: 'custom', message: 'Options must be distinct' });
    if (
      options.map((option) => option.label).join('|') !==
      'Recommended|Standard practice|Caution|Standard practice'
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid option labels' });
    if (options[3].text !== 'Not sure')
      ctx.addIssue({ code: 'custom', message: 'The final option must be Not sure' });
  }),
});
export const InterviewRubricSchema = z.strictObject({
  agentKey: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  scopeSignals: z.array(prose.max(180)).min(2).max(4).refine(distinct),
  questions: z
    .array(question)
    .min(2)
    .max(3)
    .refine((questions) => distinct(questions.map((item) => item.prompt))),
  recommendations: z
    .array(choice)
    .min(2)
    .max(3)
    .refine((items) => distinct(items.map((item) => item.text))),
});
type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;
export type InterviewRubric = DeepReadonly<z.infer<typeof InterviewRubricSchema>>;

function freeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}

// Explicit imports keep the shipped inventory visible to bundlers and reviewers.
const sources: readonly unknown[] = [
  specTraceRubric,
  archGuardRubric,
  cleanCodeRubric,
  visualGuardRubric,
  journeyWiseRubric,
  accessFirstRubric,
  frontendForgeRubric,
  apiShieldRubric,
  dataGuardRubric,
  threatSentinelRubric,
  trustKeeperRubric,
  perfLensRubric,
  scaleArchitectRubric,
  resilienceGuardRubric,
  raceWatchRubric,
  testPilotRubric,
  platformScoutRubric,
  pipelineGuardRubric,
  infraSentryRubric,
  signalWatchRubric,
  supplyShieldRubric,
  dataStewardRubric,
  docSmithRubric,
  localeGuardRubric,
  policyAuditRubric,
  modelGuardRubric,
  costWiseRubric,
  releaseGuardRubric,
  recoveryGuardRubric,
  shipReadyRubric,
];
const inventory = new Map<string, InterviewRubric>();
const catalogKeys = new Set(AGENT_CATALOG.map((entry) => entry.key));
if (catalogKeys.size !== 30 || sources.length !== 30)
  throw new Error('Invalid interview rubric inventory');
for (const source of sources) {
  const item = InterviewRubricSchema.parse(source);
  if (
    !catalogKeys.has(item.agentKey) ||
    inventory.has(item.agentKey) ||
    item.key !== `${item.agentKey}-interview-rubric`
  )
    throw new Error('Invalid interview rubric registration');
  inventory.set(item.agentKey, freeze(item));
}
if (inventory.size !== catalogKeys.size) throw new Error('Incomplete interview rubric inventory');
export const INTERVIEW_RUBRIC_AGENT_KEYS: readonly string[] = Object.freeze([...inventory.keys()]);

/** Resolve only a valid, canonical manifest with an exact registered reference. */
export function resolveInterviewRubric(manifest: unknown): InterviewRubric | null {
  const parsed = AgentManifestV1Schema.safeParse(manifest);
  if (!parsed.success || parsed.data.interviewRubricRef === null) return null;
  const rubric = inventory.get(parsed.data.key);
  const ref = parsed.data.interviewRubricRef;
  return rubric && rubric.key === ref.key && rubric.version === ref.version ? rubric : null;
}

export interface InterviewRound {
  readonly questions: readonly {
    readonly question: number;
    readonly position: number;
    readonly specialistId: string;
    readonly prompt: string;
    readonly options: readonly { readonly key: string; readonly text: string }[];
  }[];
  readonly body: string;
}

export interface InterviewQuestionSelection {
  readonly manifest: unknown;
  /** Zero-based index in the registered rubric named by `manifest`. */
  readonly questionIndex: number;
}

interface RenderableQuestion {
  readonly specialistId: string;
  readonly question: InterviewRubric['questions'][number];
}

function renderQuestions(
  selected: readonly RenderableQuestion[],
  firstQuestionNumber: number,
): InterviewRound | null {
  if (
    !Number.isInteger(firstQuestionNumber) ||
    firstQuestionNumber < 1 ||
    firstQuestionNumber + selected.length - 1 > 999
  )
    return null;
  const questions = selected.map(({ specialistId, question }, index) => ({
    question: firstQuestionNumber + index,
    position: index + 1,
    specialistId,
    prompt: question.prompt,
    options: question.options.map((option, optionIndex) => ({
      key: String.fromCharCode(65 + optionIndex),
      text: `${option.text} (${option.label}) ${option.reason}`,
    })),
  }));
  const body = questions
    .map((item, index) =>
      [
        `Question ${item.question}: ${item.prompt}`,
        ...item.options.map((option) => `- [ ] ${item.question}${option.key} ${option.text}`),
        '',
        `Why it matters ${selected[index]!.question.whyItMatters}`,
      ].join('\n'),
    )
    .join('\n\n');
  return freeze({ questions, body });
}

/** Render one to three explicitly selected registered questions as checkboxes. */
export function renderInterviewQuestionSelection(
  selection: readonly InterviewQuestionSelection[],
  firstQuestionNumber: number,
): InterviewRound | null {
  if (!Array.isArray(selection) || selection.length < 1 || selection.length > 3) return null;
  const selected: RenderableQuestion[] = [];
  const seen = new Set<string>();
  for (const item of selection) {
    if (!item || typeof item !== 'object' || !('manifest' in item)) return null;
    const rubric = resolveInterviewRubric(item.manifest);
    if (
      !rubric ||
      !Number.isInteger(item.questionIndex) ||
      item.questionIndex < 0 ||
      item.questionIndex >= rubric.questions.length
    )
      return null;
    const identity = `${rubric.agentKey}:${item.questionIndex}`;
    if (seen.has(identity)) return null;
    seen.add(identity);
    selected.push({
      specialistId: rubric.agentKey,
      question: rubric.questions[item.questionIndex]!,
    });
  }
  return renderQuestions(selected, firstQuestionNumber);
}

/** Render one planner-compatible round. No registration or I/O is performed. */
export function renderInterviewRound(
  manifest: unknown,
  firstQuestionNumber: number,
): InterviewRound | null {
  const rubric = resolveInterviewRubric(manifest);
  return rubric
    ? renderQuestions(
        rubric.questions.map((item) => ({ specialistId: rubric.agentKey, question: item })),
        firstQuestionNumber,
      )
    : null;
}
