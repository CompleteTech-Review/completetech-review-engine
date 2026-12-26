import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export interface ScopingAnswer {
  id: string;
  question: string;
  answer: string;
  rubric: string;
}
export interface ScopingRequirement {
  id: string;
  text: string;
  status: 'decided';
  answerIds: string[];
}
export interface ScopingContradiction {
  id: string;
  description: string;
  answerIds: string[];
  resolution: string;
  resolutionAnswerId: string;
}
export interface ScopingCase {
  id: string;
  project: string;
  answers: ScopingAnswer[];
  requirements: ScopingRequirement[];
  contradictions: ScopingContradiction[];
}
export interface ScopingCorpus {
  version: 'scoping-v1';
  cases: ScopingCase[];
}

const MAX_BYTES = 1024 * 1024;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function invalid(): never {
  throw new Error('Invalid scoping corpus');
}
function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || keys.some((key) => !(key in result))) invalid();
  return result;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 2000)
    invalid();
  return value;
}
function id(value: unknown): string {
  const result = text(value);
  if (result.length > 100 || !ID.test(result)) invalid();
  return result;
}
function list(value: unknown, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid();
  return value;
}
function unique(values: string[]): void {
  if (new Set(values).size !== values.length) invalid();
}
function refs(value: unknown, answers: Set<string>, min: number): string[] {
  const result = list(value, min, 100).map(id);
  unique(result);
  if (result.some((ref) => !answers.has(ref))) invalid();
  return result;
}
function parseCase(value: unknown): ScopingCase {
  const item = record(value, ['id', 'project', 'answers', 'requirements', 'contradictions']);
  const answers = list(item.answers, 1, 100).map((value) => {
    const answer = record(value, ['id', 'question', 'answer', 'rubric']);
    return {
      id: id(answer.id),
      question: text(answer.question),
      answer: text(answer.answer),
      rubric: text(answer.rubric),
    };
  });
  unique(answers.map((answer) => answer.id));
  const answerIds = new Set(answers.map((answer) => answer.id));
  const requirements = list(item.requirements, 1, 100).map((value) => {
    const requirement = record(value, ['id', 'text', 'status', 'answerIds']);
    if (requirement.status !== 'decided') invalid();
    return {
      id: id(requirement.id),
      text: text(requirement.text),
      status: 'decided' as const,
      answerIds: refs(requirement.answerIds, answerIds, 1),
    };
  });
  unique(requirements.map((requirement) => requirement.id));
  const contradictions = list(item.contradictions, 0, 100).map((value) => {
    const contradiction = record(value, [
      'id',
      'description',
      'answerIds',
      'resolution',
      'resolutionAnswerId',
    ]);
    const conflictingAnswerIds = refs(contradiction.answerIds, answerIds, 2);
    const resolutionAnswerId = id(contradiction.resolutionAnswerId);
    if (!answerIds.has(resolutionAnswerId) || conflictingAnswerIds.includes(resolutionAnswerId))
      invalid();
    return {
      id: id(contradiction.id),
      description: text(contradiction.description),
      answerIds: conflictingAnswerIds,
      resolution: text(contradiction.resolution),
      resolutionAnswerId,
    };
  });
  unique(contradictions.map((contradiction) => contradiction.id));
  return { id: id(item.id), project: text(item.project), answers, requirements, contradictions };
}

/** Read one bounded local JSON file. All cases are validated before returning any case. */
export async function loadScopingCorpus(path: string): Promise<ScopingCorpus> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) invalid();
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > MAX_BYTES) invalid();
    const data: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)),
    );
    const corpus = record(data, ['version', 'cases']);
    if (corpus.version !== 'scoping-v1') invalid();
    const cases = list(corpus.cases, 1, 100).map(parseCase);
    unique(cases.map((item) => item.id));
    cases.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { version: 'scoping-v1', cases };
  } finally {
    await file.close();
  }
}
export async function loadScopingCase(path: string, caseId: string): Promise<ScopingCase> {
  const corpus = await loadScopingCorpus(path);
  const result = corpus.cases.find((item) => item.id === caseId);
  if (!result) throw new Error('Scoping case not found');
  return result;
}
