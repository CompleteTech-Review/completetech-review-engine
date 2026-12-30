import type { TenantDatabase } from './tenant-database.js';

export interface PlannerInterviewReadInput {
  tenantId: string;
  repositoryId: string;
  sessionId: string;
}

export interface PlannerInterviewOption {
  option_key: string;
  option_text: string;
}

export interface PlannerInterviewAnswerRevision {
  option_key: string;
  observation_id: string;
  fence_id: string;
}

export interface PlannerInterviewQuestion {
  question_number: number;
  position: number;
  specialist_id: string;
  prompt: string;
  options: PlannerInterviewOption[];
  answers: PlannerInterviewAnswerRevision[];
}

export interface PlannerInterviewRound {
  round_number: number;
  questions: PlannerInterviewQuestion[];
}

export type PlannerInterviewReadResult =
  | {
      status: 'complete';
      engagements: { specialist_id: string; reason: string }[];
      rounds: PlannerInterviewRound[];
    }
  | { status: 'incomplete'; reason: 'result_limit_exceeded' };

const ROUND_LIMIT = 100;
const ENGAGEMENT_LIMIT = 100;
const QUESTION_LIMIT = 300;
const OPTION_LIMIT = 3_000;
const ANSWER_LIMIT = 30_000;

/**
 * Read history only after the caller has authorized this tenant, repository and
 * session. The single statement gives every collection the same MVCC snapshot.
 */
export async function readPlannerInterview(
  database: TenantDatabase,
  input: PlannerInterviewReadInput,
): Promise<PlannerInterviewReadResult | null> {
  const { tenantId, repositoryId, sessionId } = input;
  return database.transaction(tenantId, async (tx) => {
    const result = await tx.query<{
      engagements: unknown;
      rounds: unknown;
      overflow: boolean;
    }>(
      `WITH scope AS (
         SELECT i.id FROM planner_sessions s
         LEFT JOIN planner_interviews i
           ON i.tenant_id=s.tenant_id AND i.session_id=s.id AND i.repository_id=s.repository_id
         WHERE s.tenant_id=$1 AND s.repository_id=$2 AND s.id=$3
       ), interview AS (SELECT id FROM scope WHERE id IS NOT NULL)
       SELECT
         COALESCE((SELECT jsonb_agg(jsonb_build_object('specialist_id', e.specialist_id, 'reason', e.reason)
           ORDER BY e.specialist_id) FROM (
             SELECT specialist_id,reason FROM planner_interview_engagements
             WHERE tenant_id=$1 AND interview_id=(SELECT id FROM interview)
             ORDER BY specialist_id LIMIT ${ENGAGEMENT_LIMIT + 1}
           ) e), '[]'::jsonb) AS engagements,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('round_number', r.round_number, 'questions', r.questions)
           ORDER BY r.round_number) FROM (
             SELECT rr.round_number, rr.id,
               COALESCE((SELECT jsonb_agg(jsonb_build_object(
                 'question_number', q.question_number, 'position', q.position,
                 'specialist_id', q.specialist_id, 'prompt', q.prompt,
                 'options', COALESCE((SELECT jsonb_agg(jsonb_build_object('option_key', o.option_key, 'option_text', o.option_text) ORDER BY o.option_key)
                   FROM (SELECT option_key,option_text FROM planner_interview_options WHERE tenant_id=q.tenant_id AND question_id=q.id ORDER BY option_key LIMIT ${OPTION_LIMIT + 1}) o), '[]'::jsonb),
                 'answers', COALESCE((SELECT jsonb_agg(jsonb_build_object('option_key', a.option_key, 'observation_id', a.observation_id, 'fence_id', ob.fence_id::text) ORDER BY ob.fence_id)
                   FROM (SELECT option_key,observation_id FROM planner_interview_answers WHERE tenant_id=q.tenant_id AND question_id=q.id) a
                   JOIN planner_interview_observations ob ON ob.tenant_id=q.tenant_id AND ob.id=a.observation_id AND ob.outcome='accepted'), '[]'::jsonb)
               ) ORDER BY q.position) FROM (
                 SELECT id,tenant_id,question_number,position,specialist_id,prompt FROM planner_interview_questions
                 WHERE tenant_id=rr.tenant_id AND round_id=rr.id ORDER BY position LIMIT ${QUESTION_LIMIT + 1}
               ) q), '[]'::jsonb) AS questions
             FROM (
               SELECT r.id,r.tenant_id,r.round_number FROM planner_interview_rounds r
               JOIN planner_interview_round_seals seal ON seal.tenant_id=r.tenant_id AND seal.round_id=r.id
               WHERE r.tenant_id=$1 AND r.interview_id=(SELECT id FROM interview)
               ORDER BY r.round_number LIMIT ${ROUND_LIMIT + 1}
             ) rr
           ) r), '[]'::jsonb) AS rounds,
         (
           (SELECT count(*) FROM planner_interview_engagements WHERE tenant_id=$1 AND interview_id=(SELECT id FROM interview)) > ${ENGAGEMENT_LIMIT}
           OR (SELECT count(*) FROM planner_interview_rounds r JOIN planner_interview_round_seals s ON s.tenant_id=r.tenant_id AND s.round_id=r.id WHERE r.tenant_id=$1 AND r.interview_id=(SELECT id FROM interview)) > ${ROUND_LIMIT}
           OR (SELECT count(*) FROM planner_interview_questions WHERE tenant_id=$1 AND interview_id=(SELECT id FROM interview) AND round_id IN (SELECT r.id FROM planner_interview_rounds r JOIN planner_interview_round_seals s ON s.tenant_id=r.tenant_id AND s.round_id=r.id WHERE r.tenant_id=$1 AND r.interview_id=(SELECT id FROM interview))) > ${QUESTION_LIMIT}
           OR (SELECT count(*) FROM planner_interview_options o JOIN planner_interview_questions q ON q.tenant_id=o.tenant_id AND q.id=o.question_id JOIN planner_interview_round_seals s ON s.tenant_id=q.tenant_id AND s.round_id=q.round_id WHERE q.tenant_id=$1 AND q.interview_id=(SELECT id FROM interview)) > ${OPTION_LIMIT}
           OR (SELECT count(*) FROM planner_interview_answers a JOIN planner_interview_observations ob ON ob.tenant_id=a.tenant_id AND ob.id=a.observation_id AND ob.outcome='accepted' WHERE a.tenant_id=$1 AND a.interview_id=(SELECT id FROM interview)) > ${ANSWER_LIMIT}
         ) AS overflow
       FROM planner_sessions s WHERE s.tenant_id=$1 AND s.repository_id=$2 AND s.id=$3`,
      [tenantId, repositoryId, sessionId],
    );
    const row = result.rows[0];
    if (!row) return null;
    if (row.overflow) return { status: 'incomplete', reason: 'result_limit_exceeded' };
    return {
      status: 'complete',
      engagements: row.engagements as { specialist_id: string; reason: string }[],
      rounds: row.rounds as PlannerInterviewRound[],
    };
  });
}
